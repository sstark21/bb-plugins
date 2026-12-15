// The real plugin against fake bb in memory: what an agent reaches (CLI, rpc,
// `bb thread interactions respond`) and what only the page sends (HTTP routes).
import { Database } from "bun:sqlite";

export const PAGE = { origin: "http://127.0.0.1:38886" };

type Response = { status: number; body: any };
type Form = { threadId: string; title: string; timeoutMs: number; open: boolean; submit(value: unknown): void; detail?: string };
type Values = { language: string; push: string; cardDays: number; promptRule: boolean; extraInstructions: string };

const DEFAULTS: Values = { language: "en", push: "off", cardDays: 7, promptRule: true, extraInstructions: "" };

/** Pass the `db` of a disposed harness to load the plugin again, as a reload does. */
export async function harness(opts: { db?: Database; settings?: Partial<Values> } = {}) {
  const db = opts.db ?? new Database(":memory:");
  let values: Values = { ...DEFAULTS, ...opts.settings };
  const listeners: ((next: Values, prev: Values) => void)[] = [];
  const services: { start(signal: AbortSignal): unknown }[] = [];
  const disposers: (() => void)[] = [];
  const stopping = new AbortController();
  const routes = new Map<string, (c: unknown) => Promise<Response>>();
  const forms: (Form & { drop(): void })[] = [];
  const messages: { threadId: string; text: string }[] = [];
  const pushes: { title: string }[] = [];
  const parents: Record<string, string> = { thr_child: "thr_parent" };
  let rpc: Record<string, (input: any) => Promise<any>> = {};
  let cli: { name: string; run(argv: string[], ctx: object): Promise<{ exitCode: number; stdout?: string; stderr?: string }> };
  let tool: { name: string; description: string; instructions?: string; execute(args: unknown, ctx: object): Promise<any> };
  let caller = "owner";
  const bb = {
    settings: { define: () => ({ get: async () => values, onChange: (f: (typeof listeners)[number]) => listeners.push(f) }) },
    storage: { database: () => db, migrate: (_: unknown, m: string[]) => m.forEach((s) => db.run(s.replace(/^CREATE (TABLE|INDEX)/, "CREATE $1 IF NOT EXISTS"))) },
    realtime: { publish() {} },
    sdk: {
      threads: {
        list: async ({ threadIds }: { threadIds: string[] }) => threadIds.map((id) => ({ id, title: "test", projectId: null, parentThreadId: parents[id] ?? null })),
        send: async ({ threadId, input }: { threadId: string; input: { text: string }[] }) => void messages.push({ threadId, text: input[0]!.text }),
      },
      projects: { get: async () => ({ name: "test" }) },
      plugins: { callRpc: async ({ input }: { input: { title: string } }) => (pushes.push(input), {}) },
    },
    agents: { registerTool: (t: typeof tool) => (tool = t) },
    ui: {
      requestInput: (req: { threadId: string; title: string; timeoutMs: number; describeSubmission?(v: unknown): { detail?: string } }, o: { signal: AbortSignal }) =>
        new Promise((resolve) => {
          const form: Form & { drop(): void } = {
            threadId: req.threadId,
            title: req.title,
            timeoutMs: req.timeoutMs,
            open: true,
            drop() {
              if (!form.open) return;
              form.open = false;
              resolve({ outcome: "cancelled", reason: "plugin-disposed" });
            },
            submit(value) {
              if (!form.open) return;
              form.open = false;
              form.detail = req.describeSubmission?.(value).detail;
              resolve({ outcome: "submitted", value });
            },
          };
          forms.push(form);
          o.signal.addEventListener("abort", () => {
            form.open = false;
            resolve({ outcome: "cancelled", reason: "request-aborted" });
          });
        }),
    },
    rpc: { register: (_: unknown, h: typeof rpc) => (rpc = h) },
    cli: { register: (c: typeof cli) => (cli = c) },
    http: {
      route: (m: string, p: string, h: (c: unknown) => Promise<Response>) => routes.set(`${m} ${p}`, h),
      experimental_caller: () => ({ kind: caller }),
    },
    log: { warn() {}, info() {} },
    background: { service: (_: string, s: (typeof services)[number]) => services.push(s) },
    onDispose: (f: () => void) => disposers.push(f),
  };
  await (await import("./server")).default(bb as never);
  for (const s of services) void s.start(stopping.signal);

  const tick = () => new Promise((r) => setTimeout(r, 5));
  const api = {
    db,
    /** bb's order on reload: cards are closed first, then the dispose hooks run. */
    async dispose() {
      for (const f of forms) f.drop();
      await new Promise((r) => setTimeout(r, 5));
      stopping.abort();
      for (const f of disposers) f();
    },
    rpc: () => rpc,
    tool: () => tool,
    cliName: () => cli.name,
    messages,
    forms,
    pushes,
    setCaller: (kind: string) => (caller = kind),
    set(next: Partial<Values>) {
      const prev = values;
      values = { ...values, ...next };
      for (const f of listeners) f(values, prev);
    },
    cli: (threadId: string, ...argv: string[]) => cli.run(argv, { threadId }),
    /** What the page sends; `headers` lets a test drop the browser's Origin. */
    post: async (name: string, input: unknown, headers: Record<string, string> = PAGE): Promise<Response> => {
      const route = routes.get(`POST /${name}`);
      if (!route) return { status: 404, body: { ok: false, error: "no route" } };
      return route({ req: { header: (h: string) => headers[h.toLowerCase()], json: async () => input }, json: (body: unknown, status = 200) => ({ status, body }) });
    },
    /** An agent in `threadId` calls ask_owner: the pending tool call and the decision id. */
    async ask(threadId = "thr_child") {
      const ask = { questions: [{ question: "TEST: apply the change?", options: [{ label: "Apply abc" }, { label: "Do not apply" }], recommended: 1 }] };
      const call: { done: boolean; result: any; promise: Promise<any> } = { done: false, result: undefined, promise: tool.execute(ask, { threadId }) };
      void call.promise.then((r) => ((call.done = true), (call.result = r)));
      await tick();
      const open = (await rpc.list!(null)).open;
      return { id: open[0].id as string, call };
    },
    /** The decision as other plugins read it. */
    async get(id: string) {
      const { open, recent } = await rpc.list!(null);
      return [...open, ...recent].find((d: { id: string }) => d.id === id);
    },
    tick,
  };
  return api;
}
