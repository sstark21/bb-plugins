// bb-plugin-ask-owner: one inbox for decisions only the owner can make.
//
// An agent calls the `ask_owner` tool (any provider, through bb's plugin tools)
// with 1–6 questions, options and a recommendation. The plugin stores the
// decision, sends a push with a link to the thread (no answer buttons in the
// push), and opens a card in the thread (`bb.ui.requestInput`, renderer
// "decision"). The agent's turn ends with a waiting notice; when the owner
// answers, in the thread card or on the Decisions page, the tool result resumes
// it. If nobody waits any more (CLI ask, plugin restarted), the answer goes to
// the thread as a message. `bb decisions ask` is the fallback for agents without
// the tool.
//
// Only the owner answers: both the card and the page post to the HTTP routes
// below. Neither the CLI nor rpc can answer, and a value submitted to the card
// (`bb thread interactions respond` can do that) is not an answer by itself.
// An agent may only withdraw its own question (`bb decisions withdraw`).
//
// A reload or a restart closes every card. The question stays open, the card is
// opened again on load, and the answer then comes to the thread as a message. bb
// also tells the agent that its tool call failed and to call again, so the same
// questions asked again join the open one instead of becoming a second question.
import { randomBytes } from "node:crypto";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { answerMessage, answerSchema, answerText, askSchema, shortQuestion, validateAnswer, validateAsk, type Answer, type Ask, type Decision } from "./model";
import { pickStrings } from "./strings";

export type { Decision };

export const rpcContract = defineRpcContract({
  list: { input: z.null(), output: z.object({ open: z.array(z.custom<Decision>()), recent: z.array(z.custom<Decision>()) }) },
});

/**
 * What only the owner may do, as HTTP routes (`POST <plugin>/http/<name>`).
 * Deliberately not rpc: `bb plugin rpc call` would let any agent call those.
 */
export const ownerInputs = {
  /** `card`: sent from the thread card, which then submits the form itself. */
  answer: z.object({ id: z.string().regex(/^dec_[a-z0-9]+$/), answer: answerSchema, card: z.boolean().optional() }).strict(),
  dismiss: z.object({ id: z.string().regex(/^dec_[a-z0-9]+$/) }).strict(),
};

/** How long the card has to submit the form, so the timeline row shows the answer. */
const CARD_SUBMIT_MS = 3_000;

const DAY = 24 * 3_600_000;
/** bb keeps a card for at most seven days. */
const MAX_CARD_DAYS = 7;
/** bb accepts at most this many characters of tool instructions. */
const MAX_INSTRUCTIONS = 4096;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export default async function askOwnerPlugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    language: {
      type: "select",
      label: "Language",
      description: "Language of the card, the page, the push and the texts agents get. Reload the plugin to change the tool instructions too.",
      options: ["en", "ru"],
      experimental_optionLabels: { en: "English", ru: "Russian" },
      default: "en",
    },
    push: { type: "select", label: "Push on a new decision", options: ["on", "off"], default: "on" },
    cardDays: {
      type: "number",
      label: "Keep a question card, days",
      description: "1 to 7. After that the agent is told that you did not answer.",
      default: MAX_CARD_DAYS,
    },
    promptRule: {
      type: "boolean",
      label: "Tell agents to use ask_owner",
      description: "Adds a short rule to the instructions of every agent that has the tool. Applies after a plugin reload.",
      default: true,
    },
    extraInstructions: {
      type: "string",
      label: "Your own instructions for asking",
      description: "Appended to the rule, for example what you never want to be asked. Applies after a plugin reload.",
      experimental_multiline: true,
      default: "",
    },
  });
  // Read on every use; the tool registration below keeps the values it loaded with.
  let config = await settings.get();
  settings.onChange((next) => {
    config = next;
  });
  const text = () => pickStrings(config.language);
  const cardMs = () => Math.min(MAX_CARD_DAYS, Math.max(1, Number(config.cardDays) || MAX_CARD_DAYS)) * DAY;

  const db = bb.storage.database();
  bb.storage.migrate(db, [
    `CREATE TABLE decisions (id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, data TEXT NOT NULL)`,
    `CREATE INDEX decisions_status ON decisions(status, created_at)`,
  ]);
  const save = (d: Decision) =>
    db
      .prepare(`INSERT INTO decisions (id, thread_id, status, created_at, data) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, data = excluded.data`)
      .run(d.id, d.threadId, d.status, d.createdAt, JSON.stringify(d));
  const get = (id: string): Decision => {
    const row = db.prepare(`SELECT data FROM decisions WHERE id = ?`).get(id) as { data: string } | undefined;
    if (!row) throw new Error(`decision ${id} not found`);
    return JSON.parse(row.data) as Decision;
  };
  const list = (status: string, limit: number): Decision[] =>
    (db.prepare(`SELECT data FROM decisions WHERE status = ? ORDER BY created_at DESC LIMIT ?`).all(status, limit) as { data: string }[]).map((r) => JSON.parse(r.data) as Decision);
  const changed = () => bb.realtime.publish("changed", null);

  /** `joined`: the asker called again, so the new call waits instead of the reopened card. */
  type Outcome = { answer: Answer; via: "thread" | "page" } | { withdrawn: string } | { joined: true };
  type Waiter = { resolve(o: Outcome): void; abort: AbortController; fromCard?: Answer; reopened?: boolean };
  /** Who waits for an answer, by decision id. `fromCard`: the owner's answer, posted by the card. */
  const waiters = new Map<string, Waiter>();
  const waitFor = (id: string, reopened = false) => {
    const abort = new AbortController();
    let entry!: Waiter;
    const outcome = new Promise<Outcome>((resolve) => waiters.set(id, (entry = { resolve, abort, reopened })));
    /** Closes the card; the entry may already belong to a later call. */
    const done = () => {
      if (waiters.get(id) === entry) waiters.delete(id);
      abort.abort();
    };
    return { outcome, done };
  };
  const sameQuestions = (a: Ask, b: Ask) => {
    const key = (ask: Ask) => JSON.stringify(ask.questions.map((q) => [q.question, q.options.map((o) => o.label)]));
    return key(a) === key(b);
  };
  /** An open question of this thread whose tool call is gone. */
  const orphaned = (threadId: string, ask: Ask) =>
    list("open", 100).find((d) => d.threadId === threadId && d.delivery === "tool" && (waiters.get(d.id)?.reopened ?? !waiters.has(d.id)) && sameQuestions(d.ask, ask));

  const create = async (threadId: string, ask: Ask, delivery: Decision["delivery"]): Promise<Decision> => {
    const bad = validateAsk(ask);
    if (bad) throw new Error(bad);
    const [t] = await bb.sdk.threads.list({ threadIds: [threadId], includeHidden: true, limit: 1 });
    let projectName = "";
    if (t?.projectId) {
      try {
        projectName = ((await bb.sdk.projects.get({ projectId: t.projectId })) as unknown as { name?: string }).name ?? "";
      } catch {
        /* name is cosmetic */
      }
    }
    const d: Decision = {
      id: `dec_${randomBytes(5).toString("hex")}`,
      threadId,
      threadTitle: t?.title ?? threadId,
      projectId: t?.projectId ?? null,
      projectName,
      createdAt: Date.now(),
      status: "open",
      ask,
      answer: null,
      answeredAt: null,
      via: null,
      delivery,
    };
    save(d);
    changed();
    if (config.push === "on") {
      try {
        await bb.sdk.plugins.callRpc({
          pluginId: "push-notifications",
          method: "notifications.send",
          input: { title: text().pushTitle(d.threadTitle).slice(0, 80), body: shortQuestion(ask).slice(0, 180), threadId },
          outputSchema: z.unknown(),
        });
      } catch (cause) {
        bb.log.warn(`push failed: ${errText(cause)}`);
      }
    }
    bb.log.info(`asked ${d.id} in ${threadId}: ${shortQuestion(ask)}`);
    return d;
  };

  const settle = (d: Decision, a: Answer, via: Decision["via"]) => {
    save({ ...d, status: "answered", answer: a, answeredAt: Date.now(), via });
    changed();
    bb.log.info(`answered ${d.id} via ${via}`);
  };

  /** The owner's answer from the card or the page: wake the live tool call, else message the thread. */
  const answerByOwner = async (id: string, a: Answer, card: boolean) => {
    const d = get(id);
    if (d.status !== "open") throw new Error(`decision ${id} is already ${d.status}`);
    const bad = validateAnswer(d.ask, a);
    if (bad) throw new Error(bad);
    const via = card ? "thread" : "page";
    const w = waiters.get(id);
    if (w && card) {
      w.fromCard = a;
      // normally the card submits the form right after; do not depend on it
      setTimeout(() => w.resolve({ answer: a, via }), CARD_SUBMIT_MS);
    } else if (w) {
      w.resolve({ answer: a, via });
    } else {
      await bb.sdk.threads.send({ threadId: d.threadId, mode: "auto", input: [{ type: "text", text: answerMessage(text(), d, a), mentions: [] }] });
      settle(d, a, via);
    }
  };

  /** An agent takes back a question: the asker, or the thread that spawned it. */
  const withdraw = async (id: string, by: string, reason: string) => {
    const d = get(id);
    if (by !== d.threadId) {
      const [asker] = await bb.sdk.threads.list({ threadIds: [d.threadId], includeHidden: true, limit: 1 });
      if (asker?.parentThreadId !== by) throw new Error(`only the asking thread ${d.threadId} or its parent can withdraw ${id}`);
    }
    // read again after the await: the owner may have answered meanwhile
    const now = get(id);
    const w = waiters.get(id);
    if (now.status !== "open" || w?.fromCard) throw new Error(`decision ${id} is already ${w?.fromCard ? "answered" : now.status}`);
    const withdrawn = { by, reason, at: Date.now() };
    save({ ...now, status: "withdrawn", withdrawn });
    changed();
    bb.log.info(`withdrawn ${id} by ${by}`);
    const notice = text().withdrawn(by, reason);
    if (w) w.resolve({ withdrawn: notice });
    else if (by !== d.threadId) {
      await bb.sdk.threads.send({ threadId: d.threadId, mode: "auto", input: [{ type: "text", text: `[bb decisions] ${id}. ${notice}`, mentions: [] }] });
    }
  };

  // ------------------------------------------------------------ the thread card

  /** Waits on the card. null: closed without an answer; "kept": bb took the card away, the question stays. */
  const showCard = async (d: Decision, timeoutMs: number): Promise<Outcome | "kept" | null> => {
    const signal = waiters.get(d.id)!.abort.signal;
    for (;;) {
      const r = await bb.ui.requestInput(
        {
          threadId: d.threadId,
          rendererId: "decision",
          title: text().cardTitle,
          payload: { id: d.id, ask: d.ask } as unknown as Parameters<typeof bb.ui.requestInput>[0]["payload"],
          timeoutMs,
          describeSubmission: () => {
            const a = waiters.get(d.id)?.fromCard;
            return { title: text().cardTitle, detail: a ? answerText(text(), d.ask, a) : text().notCounted };
          },
        },
        { signal },
      );
      if (r.outcome !== "submitted") return r.reason === "plugin-disposed" || r.reason === "server-restarted" ? "kept" : null;
      // the submitted value is ignored: the owner's answer is the one the card posted
      const a = waiters.get(d.id)?.fromCard;
      if (a) return { answer: a, via: "thread" };
      if (signal.aborted) return null;
      bb.log.warn(`${d.id}: form submitted without the owner's answer, asking again`);
    }
  };

  /** A question whose tool call is gone (reload, restart): the card again, the outcome as a message. */
  const reopen = async (d: Decision) => {
    const { outcome, done } = waitFor(d.id, true);
    const say = (message: string) => bb.sdk.threads.send({ threadId: d.threadId, mode: "auto", input: [{ type: "text", text: message, mentions: [] }] });
    try {
      if (!d.notified) {
        save({ ...d, notified: true });
        await say(text().reloadNotice(d.id)).catch((e) => bb.log.warn(`${d.id}: ${errText(e)}`));
      }
      // without a card the question is still on the Decisions page
      const o = await Promise.race([showCard(d, Math.max(cardMs() - (Date.now() - d.createdAt), DAY)).catch(() => "kept" as const), outcome]);
      if (o === "kept" || (o && "joined" in o)) return;
      if (!o) {
        if (get(d.id).status === "open") {
          save({ ...get(d.id), status: "cancelled" });
          changed();
        }
        await say(text().unansweredNotice(d.id));
      } else if ("withdrawn" in o) {
        if (get(d.id).withdrawn?.by !== d.threadId) await say(`[bb decisions] ${d.id}. ${o.withdrawn}`);
      } else {
        await say(answerMessage(text(), d, o.answer));
        settle(get(d.id), o.answer, o.via);
      }
    } catch (cause) {
      bb.log.warn(`${d.id}: ${errText(cause)}`);
    } finally {
      done();
    }
  };

  bb.background.service("cards", {
    start: async (signal) => {
      for (const d of list("open", 100)) if (d.card && !waiters.has(d.id)) void reopen(d);
      await new Promise<void>((resolve) => (signal.aborted ? resolve() : signal.addEventListener("abort", () => resolve(), { once: true })));
    },
  });

  // ------------------------------------------------------------ the agent tool

  const registered = text();
  const instructions = [config.promptRule ? registered.rule : "", config.extraInstructions.trim()].filter(Boolean).join(" ").slice(0, MAX_INSTRUCTIONS);
  bb.agents.registerTool({
    name: "ask_owner",
    description: registered.toolDescription,
    ...(instructions ? { instructions } : {}),
    presentation: { label: { pending: registered.toolPending, completed: registered.toolCompleted } },
    parameters: askSchema,
    async execute(args, ctx) {
      const open = orphaned(ctx.threadId, args);
      if (open) waiters.get(open.id)?.resolve({ joined: true });
      const d: Decision = { ...(open ?? (await create(ctx.threadId, args, "tool"))), card: true };
      save(d);
      const { outcome, done } = waitFor(d.id);
      try {
        const o = await Promise.race([showCard(d, cardMs()).catch(() => null), outcome]);
        if (o === "kept") return text().reloading(d.id);
        if (!o) {
          if (get(d.id).status === "open") {
            save({ ...get(d.id), status: "cancelled" });
            changed();
          }
          return { content: [{ type: "text", text: text().unanswered }] };
        }
        if ("withdrawn" in o) return o.withdrawn;
        // only a reopened card can be joined, never a live call like this one
        if ("joined" in o) return text().reloading(d.id);
        settle(get(d.id), o.answer, o.via);
        return answerText(text(), d.ask, o.answer);
      } finally {
        done();
      }
    },
  });

  // ------------------------------------------------------------ RPC + CLI

  bb.rpc.register(rpcContract, {
    list: async () => ({ open: list("open", 100), recent: [...list("answered", 20), ...list("cancelled", 10), ...list("withdrawn", 10)].sort((a, b) => b.createdAt - a.createdAt).slice(0, 20) }),
  });

  const dismiss = (id: string) => {
    const d = get(id);
    waiters.get(id)?.abort.abort();
    if (d.status === "open") save({ ...d, status: "cancelled" });
    changed();
  };

  // bb itself refuses a foreign Origin and non-JSON bodies on these routes. Requiring
  // an Origin at all keeps CLI-style callers out; it is not proof against a local
  // process that forges browser headers (bb has no such proof for plugins).
  // Tells an agent on another machine from the owner; absent in older bb versions.
  const http = bb.http as typeof bb.http & { experimental_caller?: (c: unknown) => { kind: string } };
  const callerKind = http.experimental_caller && ((c: unknown) => http.experimental_caller!(c).kind);
  function ownerRoute<K extends keyof typeof ownerInputs>(name: K, action: (input: z.infer<(typeof ownerInputs)[K]>) => unknown) {
    bb.http.route("POST", `/${name}`, async (c) => {
      if (!c.req.header("origin") || (callerKind?.(c) ?? "owner") !== "owner") return c.json({ ok: false, error: text().ownerOnly }, 403);
      try {
        await action(ownerInputs[name].parse(await c.req.json()) as z.infer<(typeof ownerInputs)[K]>);
        return c.json({ ok: true });
      } catch (cause) {
        return c.json({ ok: false, error: errText(cause) }, 400);
      }
    });
  }
  ownerRoute("answer", ({ id, answer, card }) => answerByOwner(id, answer, card ?? false));
  ownerRoute("dismiss", ({ id }) => dismiss(id));

  const fmt = (d: Decision) => {
    const t = text();
    return [
      `${d.id}  ${d.status}  ${new Date(d.createdAt).toLocaleString(t.locale)}  ${d.projectName ? `${d.projectName} / ` : ""}${d.threadTitle} (${d.threadId})`,
      ...d.ask.questions.map(
        (q, i) => `  ${i + 1}. ${q.question}\n${q.options.map((o, j) => `     ${j + 1}) ${o.label}${j + 1 === q.recommended ? `  ${t.cliRecommended}` : ""}${o.detail ? ` — ${o.detail}` : ""}`).join("\n")}${q.why ? `\n     ${t.cliWhy}${q.why}` : ""}`,
      ),
      ...(d.answer ? [`  ${t.cliAnswer(String(d.via))}${answerText(t, d.ask, d.answer).replace(/\n/g, "\n  ")}`] : []),
      ...(d.withdrawn ? [`  ${t.cliWithdrawn(d.withdrawn.by, d.withdrawn.reason)}`] : []),
    ].join("\n");
  };

  bb.cli.register({
    name: "decisions",
    summary: "Owner's decisions inbox: questions from all threads; only the owner answers",
    commands: [
      { name: "list", summary: "Open decisions (--all for recent answered and withdrawn too)", usage: "list [--all] [--json]" },
      { name: "show", summary: "One decision", usage: "show <id>" },
      { name: "withdraw", summary: "Take back a question you (or your child thread) asked; not an answer", usage: "withdraw <id> --reason TEXT" },
      { name: "ask", summary: "Fallback for agents without the ask_owner tool: the answer comes back as a message", usage: "ask --question Q --option A --option B --recommend N [--why W] [--thread ID]" },
    ],
    async run(argv, ctx) {
      const [command, ...rest] = argv;
      const all = (name: string) => rest.flatMap((a, i) => (a === name && rest[i + 1] !== undefined ? [rest[i + 1]!] : []));
      const one = (name: string) => all(name)[0];
      const pos = rest.filter((a, i) => !a.startsWith("--") && !(i > 0 && rest[i - 1]!.startsWith("--")));
      const ok = (stdout: string) => ({ exitCode: 0, stdout: stdout.endsWith("\n") ? stdout : `${stdout}\n` });
      try {
        switch (command) {
          case "list": {
            const ds = [...list("open", 100), ...(rest.includes("--all") ? [...list("answered", 20), ...list("withdrawn", 10)] : [])];
            return ok(rest.includes("--json") ? JSON.stringify(ds) : ds.map(fmt).join("\n\n") || "No open decisions.");
          }
          case "show":
            return ok(fmt(get(pos[0] ?? "")));
          case "answer":
            throw new Error(`${text().ownerOnly}. To take back your own question: bb decisions withdraw <id> --reason TEXT`);
          case "withdraw": {
            const id = pos[0];
            const reason = one("--reason")?.trim().slice(0, 500);
            if (!id || !reason) throw new Error("usage: bb decisions withdraw <id> --reason TEXT");
            if (!ctx.threadId) throw new Error("run inside the bb thread that asked");
            await withdraw(id, ctx.threadId, reason);
            return ok(`Withdrawn ${id}.`);
          }
          case "ask": {
            const threadId = one("--thread") ?? ctx.threadId;
            if (!threadId) throw new Error("run inside a bb thread or pass --thread <id>");
            const ask = askSchema.parse({
              questions: [{ question: one("--question"), options: all("--option").map((label) => ({ label })), recommended: Number(one("--recommend")), why: one("--why") }],
            });
            const d = await create(threadId, ask, "message");
            return ok(text().cliAsked(d.id));
          }
          default:
            return { exitCode: command && command !== "help" && command !== "--help" ? 1 : 0, stdout: "Usage: bb decisions list|show|ask|withdraw (see --help of each)\n" };
        }
      } catch (cause) {
        return { exitCode: 1, stderr: `bb decisions ${command}: ${errText(cause)}\n` };
      }
    },
  });

  bb.onDispose(() => {
    for (const w of waiters.values()) w.abort.abort();
    waiters.clear();
  });
}
