// bb-plugin-ask-owner: the answer form (thread card and page) and the Decisions page.
import { useCallback, useEffect, useState } from "react";
import { definePluginApp, useBbNavigate, useRpc, useSettings } from "@get-bb/plugin-sdk/app";
import type { z } from "zod";
import type { Answer, Ask } from "./model";
import type { Decision, ownerInputs, rpcContract } from "./server";
import { pickStrings, type Strings } from "./strings";

const POLL_MS = 15_000;
const BASE = "/api/v1/plugins/ask-owner";

// The sidebar title is fixed when the app registers, so the language is read once before that.
const loadedLanguage: unknown = await fetch(`${BASE}/settings`, { signal: AbortSignal.timeout(3_000) })
  .then((r) => r.json())
  .then((b: { values?: { language?: unknown } }) => b.values?.language)
  .catch(() => undefined);

function useStrings(): Strings {
  return pickStrings(useSettings().values?.language ?? loadedLanguage);
}

const time = (t: Strings, ms: number) => new Date(ms).toLocaleString(t.locale, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

/** Owner-only actions go over HTTP routes, not rpc (see server.ts). */
async function ownerCall<K extends keyof typeof ownerInputs>(name: K, input: z.input<(typeof ownerInputs)[K]>): Promise<void> {
  const res = await fetch(`${BASE}/http/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
  const body = (await res.json().catch(() => null)) as { ok?: boolean; error?: unknown } | null;
  if (!body?.ok) throw new Error(typeof body?.error === "string" ? body.error : `HTTP ${res.status}`);
}

/** Questions with option buttons; the recommended option is preselected and marked. */
function DecisionForm({ ask, busy, onSubmit, onCancel }: { ask: Ask; busy: boolean; onSubmit(a: Answer): void; onCancel?(): void }) {
  const t = useStrings();
  const [choices, setChoices] = useState<(number | null)[]>(() => ask.questions.map((q) => q.recommended));
  const [comments, setComments] = useState<string[]>(() => ask.questions.map(() => ""));
  const ready = ask.questions.every((_, i) => choices[i] !== null || comments[i]!.trim());
  return (
    <div className="flex flex-col gap-4">
      {ask.context ? <p className="whitespace-pre-wrap text-muted-foreground">{ask.context}</p> : null}
      {ask.questions.map((q, i) => (
        <fieldset key={i} className="flex flex-col gap-2">
          <legend className="mb-1 whitespace-pre-wrap font-medium">
            {ask.questions.length > 1 ? `${i + 1}. ` : ""}
            {q.question}
          </legend>
          <div className="flex flex-col gap-1">
            {q.options.map((o, j) => {
              const n = j + 1;
              const on = choices[i] === n;
              return (
                <button
                  key={j}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setChoices((c) => c.map((x, k) => (k === i ? (on ? null : n) : x)))}
                  className={`flex flex-col items-start rounded-md border px-3 py-2 text-left ${on ? "border-foreground bg-muted" : "border-border hover:bg-muted"}`}
                >
                  <span>
                    {n}. {o.label}
                    {n === q.recommended ? <span className="ml-2 rounded bg-foreground px-1.5 py-0.5 text-[11px] text-background">{t.recommended}</span> : null}
                  </span>
                  {o.detail ? <span className="text-xs text-muted-foreground">{o.detail}</span> : null}
                </button>
              );
            })}
          </div>
          {q.why ? (
            <p className="text-xs text-muted-foreground">
              {t.why}
              {q.why}
            </p>
          ) : null}
          <input
            value={comments[i]}
            onChange={(e) => setComments((c) => c.map((x, k) => (k === i ? e.target.value : x)))}
            placeholder={choices[i] === null ? t.ownAnswer : t.optionalComment}
            className="rounded-md border border-border bg-transparent px-2 py-1.5"
          />
        </fieldset>
      ))}
      <div className="flex gap-2">
        <button
          type="button"
          disabled={!ready || busy}
          onClick={() => onSubmit({ answers: ask.questions.map((_, i) => ({ choice: choices[i] ?? null, comment: comments[i]!.trim() })) })}
          className="rounded-md bg-foreground px-3 py-1.5 text-background disabled:opacity-50"
        >
          {t.answer}
        </button>
        {onCancel ? (
          <button type="button" disabled={busy} onClick={onCancel} className="rounded-md px-3 py-1.5 text-muted-foreground hover:bg-muted">
            {t.notNow}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** The card that replaces the thread composer while the agent waits. */
function DecisionCard({ interaction, submit, cancel }: { interaction: { payload: unknown }; submit(v: unknown): Promise<void>; cancel(): Promise<void> }) {
  const t = useStrings();
  const p = interaction.payload as { id: string; ask: Ask };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex max-h-[60vh] flex-col gap-2 overflow-y-auto p-3 text-sm">
      <span className="text-xs text-muted-foreground">{t.cardHeader(p.id)}</span>
      <DecisionForm
        ask={p.ask}
        busy={busy}
        onSubmit={(a) => {
          setBusy(true);
          setError(null);
          void ownerCall("answer", { id: p.id, answer: a, card: true })
            .then(
              // closes the card; the server may have closed it already
              () => submit(a as unknown as Parameters<typeof submit>[0]).catch(() => {}),
              (e) => setError(e instanceof Error ? e.message : String(e)),
            )
            .finally(() => setBusy(false));
        }}
        onCancel={() => void cancel()}
      />
      {error ? <div className="text-destructive">{error}</div> : null}
    </div>
  );
}

function useDecisions() {
  const rpc = useRpc<typeof rpcContract>();
  const [data, setData] = useState<{ open: Decision[]; recent: Decision[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      rpc.call("list", null).then(
        (d) => (setData(d), setError(null)),
        (e) => setError(e instanceof Error ? e.message : String(e)),
      ),
    [rpc],
  );
  useEffect(() => {
    load();
    const id = setInterval(load, POLL_MS);
    return () => clearInterval(id);
  }, [load]);
  return { data, error, load, rpc, setError };
}

function OpenDecision({ d, onAnswer, onDismiss }: { d: Decision; onAnswer(a: Answer): Promise<void>; onDismiss(): Promise<void> }) {
  const t = useStrings();
  const nav = useBbNavigate();
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex flex-col gap-3 rounded-md border border-border p-4">
      <div className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
        <button type="button" className="min-w-0 truncate text-left text-primary hover:underline" onClick={() => nav.toThread(d.threadId)}>
          {d.projectName ? `${d.projectName} / ` : ""}
          {d.threadTitle}
        </button>
        <span className="shrink-0">{time(t, d.createdAt)}</span>
      </div>
      <DecisionForm
        ask={d.ask}
        busy={busy}
        onSubmit={(a) => {
          setBusy(true);
          void onAnswer(a).finally(() => setBusy(false));
        }}
        onCancel={() => {
          setBusy(true);
          void onDismiss().finally(() => setBusy(false));
        }}
      />
    </div>
  );
}

function DecisionsPage() {
  const t = useStrings();
  const { data, error, load, setError } = useDecisions();
  const nav = useBbNavigate();
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 p-6 text-sm">
      <header className="flex items-baseline justify-between">
        <h1 className="text-lg font-semibold">{t.pageTitle}</h1>
        <span className="text-xs text-muted-foreground">{t.pageSubtitle}</span>
      </header>
      {error ? <div className="rounded border border-destructive/40 p-3 text-destructive">{error}</div> : null}
      {data && data.open.length === 0 ? <p className="text-muted-foreground">{t.nothingWaits}</p> : null}
      {data?.open.map((d) => (
        <OpenDecision
          key={d.id}
          d={d}
          onAnswer={(answer) => ownerCall("answer", { id: d.id, answer }).then(load, fail)}
          onDismiss={() => ownerCall("dismiss", { id: d.id }).then(load, fail)}
        />
      ))}
      {data?.recent.length ? (
        <section className="flex flex-col gap-1">
          <h2 className="font-medium">{t.recent}</h2>
          {data.recent.map((d) => (
            <div key={d.id} className="flex flex-col border-b border-border py-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <button type="button" className="min-w-0 truncate text-left text-primary hover:underline" onClick={() => nav.toThread(d.threadId)}>
                  {d.ask.questions[0]!.question.split("\n")[0]}
                </button>
                <span className="shrink-0 text-xs text-muted-foreground">{d.status === "answered" ? t.answeredAt(time(t, d.answeredAt!)) : d.withdrawn ? t.withdrawnShort : t.closedShort}</span>
              </div>
              {d.withdrawn ? <span className="text-xs text-muted-foreground">{d.withdrawn.reason}</span> : null}
              {d.answer ? (
                <span className="text-xs text-muted-foreground">
                  {d.answer.answers.map((a, i) => (a.choice ? d.ask.questions[i]!.options[a.choice - 1]!.label : a.comment)).join(" · ")}
                </span>
              ) : null}
            </div>
          ))}
        </section>
      ) : null}
    </div>
  );
}

function useDecisionsBadge() {
  const t = useStrings();
  const { data } = useDecisions();
  const n = data?.open.length ?? 0;
  if (!n) return null;
  return { text: String(n), tone: "neutral" as const, label: t.badge(n) };
}

/** Signpost glyph (lucide "signpost"). */
function SignpostIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 13v8" />
      <path d="M12 3v3" />
      <path d="M4 6a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1h13a2 2 0 0 0 1.152-.365l3.424-2.317a1 1 0 0 0 0-1.635l-3.424-2.318A2 2 0 0 0 17 6z" />
    </svg>
  );
}

export default definePluginApp((app) => {
  app.experimental_icons.register({ name: "ask-owner/signpost", component: SignpostIcon });
  app.slots.pendingInteraction({ id: "decision", component: DecisionCard as never });
  app.slots.navPanel({
    id: "decisions",
    title: pickStrings(loadedLanguage).pageTitle,
    icon: "ask-owner/signpost",
    path: "decisions",
    component: DecisionsPage,
    experimental_useBadge: useDecisionsBadge,
  });
});
