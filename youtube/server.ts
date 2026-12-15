// bb-plugin-youtube: a transcript and a summary with slides for a YouTube link,
// and task candidates for your bb projects made from what the summaries say
// (tasks.ts). `bb youtube …` and the YouTube page share one job queue; results
// are cached per video id (store.ts). Taking or rejecting a task is the owner's
// decision: those actions exist only as HTTP routes the page calls.
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cliCommand, defineCli, defineRpcContract, PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { firstLine, type AlphaSource, type SourceItem } from "./alpha";
import { buildContext, parseProjects, type Project } from "./context";
import { Jobs, type Job, type JobKind } from "./jobs";
import { clock, parseVideoId, usageLine, watchUrl } from "./lib";
import { collect, spend, taskTotals } from "./overview";
import { Store, type VideoRecord } from "./store";
import { DEFAULT_WHISPER_MODEL, doctor, download, modelPath, MODELS, modelUrl, type ModelName } from "./setup";
import { setLanguage, t } from "./strings";
import { DEFAULT_FOCUS, makeSummary, type SummaryOptions } from "./summary";
import { brief, byScore, Generator, importTasks, taskSchema, TaskStore, type Task } from "./tasks";
import { ensureVenv, exists, findBin, requireBin, run, YTDLP } from "./tools";
import { makeTranscript, type Deps, type SourceChoice } from "./transcript";
import { hubState, xReportSchema, xReports } from "./xfeed";

const CHANGED = "changed";
/** Sub-path of the X tab on the plugin page. */
const X_PAGE = "x";
const DEFAULT_WAIT_MS = 100_000;

const usageSchema = z.object({
  model: z.string(), input: z.number(), cacheWrite: z.number(), cacheRead: z.number(), output: z.number(), total: z.number(), usd: z.number(), seconds: z.number(),
});
const jobSchema = z.object({
  id: z.string(), kind: z.enum(["transcript", "summary"]), state: z.enum(["queued", "running", "done", "error"]), stage: z.string(), error: z.string().nullable(), cached: z.boolean(), at: z.number(),
});
const videoSchema = z.object({
  id: z.string(),
  title: z.string(),
  channel: z.string(),
  uploadDate: z.string(),
  duration: z.number(),
  source: z.string().nullable(),
  summary: z.object({ at: z.number(), usage: usageSchema, slides: z.number() }).nullable(),
  job: jobSchema.nullable(),
});
export type VideoItem = z.infer<typeof videoSchema>;

const idSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/);
const taskIdSchema = z.string().regex(/^t-\d{3,}$/);
const insightSchema = z.object({ text: z.string(), url: z.string().nullable() });
const spendSchema = z.object({ runs: z.number(), total: z.number(), usd: z.number() });
const overviewSchema = z.object({
  days: z.number(),
  sources: z.array(z.object({ id: z.string(), label: z.string(), total: z.number(), fresh: z.number(), lastAt: z.number().nullable(), error: z.string().nullable() })),
  feed: z.array(z.object({ key: z.string(), source: z.string(), sourceLabel: z.string(), title: z.string(), at: z.number(), page: z.string(), insights: z.array(insightSchema) })),
  tasks: z.object({
    byStatus: z.object({ new: z.number(), taken: z.number(), rejected: z.number() }),
    byProject: z.array(z.object({ project: z.string(), new: z.number(), taken: z.number(), rejected: z.number() })),
    taken: z.object({ count: z.number(), hours: z.number(), tokensK: z.number() }),
  }),
  usage: z.object({ summaries: spendSchema, tasks: spendSchema }),
});
export type OverviewData = z.infer<typeof overviewSchema>;

const configSchema = z.object({
  language: z.enum(["en", "ru"]),
  /** The hub plugin is installed: its X reports are a second source. */
  hub: z.boolean(),
  projects: z.array(z.object({ name: z.string(), selected: z.boolean() })),
  shareRules: z.boolean(),
});
export type PageConfig = z.infer<typeof configSchema>;

/** What only the owner does; each is one HTTP route (see ownerRoute). */
export const ownerInputs = {
  take: z.object({ id: taskIdSchema }),
  reject: z.object({ id: taskIdSchema, reason: z.string().trim().min(1).max(300) }),
  restore: z.object({ id: taskIdSchema }),
  projects: z.object({ projects: z.array(z.string().max(200)).max(50), shareRules: z.boolean() }),
};

export const rpcContract = defineRpcContract({
  config: { input: z.null(), output: configSchema },
  overview: { input: z.object({ days: z.number().int().min(1).max(365) }), output: overviewSchema },
  tasks: { input: z.null(), output: z.object({ tasks: z.array(taskSchema), generating: z.array(z.string()), failed: z.array(z.object({ key: z.string(), error: z.string() })) }) },
  list: { input: z.null(), output: z.object({ videos: z.array(videoSchema) }) },
  video: { input: z.object({ id: idSchema }), output: z.object({ video: videoSchema.nullable(), summary: z.string().nullable(), transcript: z.string().nullable() }) },
  slide: { input: z.object({ id: idSchema, n: z.string().regex(/^\d{3}$/) }), output: z.object({ dataUrl: z.string().nullable() }) },
  xReports: { input: z.null(), output: z.object({ reports: z.array(xReportSchema), error: z.string().nullable() }) },
  add: {
    input: z.object({ url: z.string().max(500), kind: z.enum(["transcript", "summary"]), force: z.boolean().optional() }),
    output: z.object({ id: idSchema }),
  },
});

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    language: { type: "select", label: "Language", description: "Language of the page, the CLI, new summaries and new tasks.", options: ["en", "ru"], experimental_optionLabels: { en: "English", ru: "Russian" }, default: "en" },
    summaryLanguage: { type: "string", label: "Summary and task language", description: "Any language, for example German. Empty: the same as Language.", default: "" },
    focus: { type: "string", label: "Topics to look for", description: "What the takeaways of a summary are picked for.", default: DEFAULT_FOCUS, experimental_multiline: true },
    summaryModel: { type: "string", label: "Model", description: "Claude Code model for summaries and tasks (your own account).", default: "sonnet" },
    taskProjects: { type: "string", label: "Task projects", description: "bb projects that get task candidates, comma separated; \"label=bb name\" to show another name. Empty: no tasks are made. The Tasks tab can fill this in.", default: "" },
    tasksThread: { type: "string", label: "Task thread title", description: "A taken task goes to the project's thread with this title. Empty: every task starts a new thread.", default: "" },
    shareProjectRules: { type: "boolean", label: "Send project rules to the model", description: "Adds ~/.bb/AGENTS.md, each task project's AGENTS.md or CLAUDE.md and your local plugin and skill names to the task run.", default: false },
    slideCrop: { type: "string", label: "Slide crop by channel", description: "\"@channel=left,top,right,bottom\" as fractions of the frame, rules separated by \";\". Empty: whole frames.", default: "" },
    whisperModel: { type: "string", label: "whisper.cpp model", description: "Used for videos without subtitles. Download one: bb youtube setup --model large-v3-turbo.", default: DEFAULT_WHISPER_MODEL },
  });
  setLanguage((await settings.get()).language);

  const store = new Store(join(await bb.storage.experimental_directory(), "videos"));
  await mkdir(store.root, { recursive: true });
  const abort = new AbortController();
  bb.onDispose(() => abort.abort());
  const changed = () => {
    if (!abort.signal.aborted) bb.realtime.publish(CHANGED, {});
  };
  const jobs = new Jobs(changed);
  const log = (message: string) => bb.log.info(message);

  const deps = (stage: (text: string) => void): Deps => ({
    run,
    store,
    signal: abort.signal,
    log,
    stage,
    async tools() {
      await ensureVenv(false, abort.signal);
      return { ytdlp: YTDLP, deno: await findBin("deno"), ffmpeg: await requireBin("ffmpeg", "brew install ffmpeg") };
    },
    async speech() {
      const model = (await settings.get()).whisperModel;
      if (!(await exists(model))) throw new Error(t.noModel(model));
      return { whisper: await requireBin("whisper-cli", "brew install whisper-cpp"), model };
    },
    subtitlesBlockedUntil: async () => (await bb.storage.kv.get<number>("subtitlesBlockedUntil")) ?? 0,
    blockSubtitles: (until) => bb.storage.kv.set("subtitlesBlockedUntil", until),
  });

  async function summaryOptions(): Promise<SummaryOptions> {
    const c = await settings.get();
    return { model: c.summaryModel.trim() || "sonnet", focus: c.focus, outputLanguage: c.summaryLanguage, slideCrop: c.slideCrop };
  }

  // --- Sources of insights and the tasks made of them ----------------------

  const hubReports = async () => xReports(await bb.sdk.plugins.callRpc({ pluginId: "hub", method: "state", input: {}, outputSchema: hubState }));

  /** The X reports exist only where the hub plugin runs. */
  const hubAvailable = async (): Promise<boolean> =>
    bb.sdk.plugins.list().then(
      ({ plugins }) => plugins.some((p) => p.id === "hub" && p.status === "running"),
      () => false,
    );

  const allSources: AlphaSource[] = [
    {
      id: "youtube",
      label: "YouTube",
      async list() {
        const items: SourceItem[] = [];
        for (const record of await store.list()) {
          const markdown = record.summary ? await store.text(record.meta.id, "summary.md") : null;
          if (!markdown) continue;
          const { id, title } = record.meta;
          items.push({ key: `yt:${id}`, source: "youtube", title, at: record.summary!.at, page: id, url: watchUrl(id), markdown });
        }
        return items;
      },
    },
    {
      id: "x",
      label: "X",
      async list() {
        return (await hubReports()).map((r) => ({
          key: `x:${r.id}`,
          source: "x",
          title: `${r.project}: ${firstLine(r.markdown, new Date(r.at).toLocaleDateString(t.locale))}`,
          at: r.at,
          page: X_PAGE,
          url: null,
          markdown: r.markdown,
        }));
      },
    },
  ];

  const sources = async (): Promise<AlphaSource[]> => ((await hubAvailable()) ? allSources : allSources.filter((s) => s.id !== "x"));

  const dataDir = await bb.storage.experimental_directory();
  const tasks = new TaskStore(join(dataDir, "tasks.json"));
  const usageFile = join(store.root, "usage.jsonl");

  type BbProject = { id: string; name: string; sources?: { path?: string | null; isDefault?: boolean }[] };
  const bbProjects = async () => (await bb.sdk.projects.list()) as unknown as BbProject[];

  async function projects(): Promise<Project[]> {
    const all = await bbProjects();
    return parseProjects((await settings.get()).taskProjects).map(({ name, bbName }) => {
      const found = all.find((p) => p.name === bbName);
      const source = found?.sources?.find((s) => s.isDefault) ?? found?.sources?.[0];
      return { name, id: found?.id ?? null, path: source?.path ?? null };
    });
  }

  const generator = new Generator({
    store: tasks,
    run,
    signal: abort.signal,
    log,
    changed,
    usageFile,
    claude: () => requireBin("claude", t.claudeHint),
    settings: async () => {
      const c = await settings.get();
      return { model: c.summaryModel.trim() || "sonnet", projects: parseProjects(c.taskProjects).map((p) => p.name), language: c.summaryLanguage.trim() || t.languageName };
    },
    context: async () => {
      const share = (await settings.get()).shareProjectRules;
      // Only locally installed plugins: the built-in ones are not work for these projects.
      const plugins = share ? (await bb.sdk.plugins.list()).plugins.filter((p) => p.source.startsWith("path:")) : [];
      return buildContext(await projects(), plugins, share);
    },
  });

  const scan = async () => generator.scan(await sources());

  async function findTask(id: string): Promise<Task> {
    const task = (await tasks.read()).tasks.find((x) => x.id === id);
    if (!task) throw new Error(t.noTask(id));
    return task;
  }

  const setTask = (id: string, change: Partial<Task>) => tasks.update((s) => void Object.assign(s.tasks.find((x) => x.id === id)!, change));

  /**
   * Sends the task to the project's task thread, or starts a new thread for it.
   * The task is marked taken first, so a second tap cannot send it twice; a
   * failed send takes the mark back.
   */
  async function take(id: string): Promise<void> {
    const task = await findTask(id);
    const project = (await projects()).find((p) => p.name === task.project);
    if (!project?.id) throw new Error(t.noProject(task.project));
    const title = (await settings.get()).tasksThread.trim();
    let threadId: string | null = null;
    if (title) {
      const threads = await bb.sdk.threads.list({ projectId: project.id, archived: false, includeHidden: true, limit: 200 });
      threadId = threads.find((x) => x.title === title)?.id ?? null;
      if (!threadId) throw new Error(t.noThread(task.project, title));
    }
    await tasks.update((s) => {
      const current = s.tasks.find((x) => x.id === id)!;
      if (current.status !== "new") throw new Error(t.taskDecided(id, current.status === "taken"));
      Object.assign(current, { status: "taken", threadId, decidedAt: Date.now() });
    });
    const input = [{ type: "text" as const, text: brief(task), mentions: [] }];
    try {
      if (threadId) await bb.sdk.threads.send({ threadId, mode: "queue-if-active", input });
      else {
        const thread = await bb.sdk.threads.spawn({ projectId: project.id, title: `${task.type}: ${task.title}`.slice(0, 100), environment: { type: "project-default" }, input });
        threadId = thread.id;
        await setTask(id, { threadId });
      }
    } catch (cause) {
      await setTask(id, { status: "new", threadId: null, decidedAt: null });
      throw cause;
    }
    log(`task ${id} sent to ${threadId}`);
    changed();
  }

  /** The projects picked on the page. An entry that already has its own label keeps it. */
  async function chooseProjects(names: string[], shareRules: boolean): Promise<void> {
    const current = parseProjects((await settings.get()).taskProjects);
    const entries = names
      .filter((name) => !/[,=]/.test(name))
      .map((name) => {
        const kept = current.find((p) => p.bbName === name);
        return kept && kept.name !== kept.bbName ? `${kept.name}=${kept.bbName}` : name;
      });
    await settings.experimental_set({ taskProjects: entries.join(", "), shareProjectRules: shareRules });
  }

  async function decide(id: string, change: Pick<Task, "status" | "reason" | "decidedAt">, from: Task["status"]): Promise<{ id: string }> {
    await tasks.update((s) => {
      const task = s.tasks.find((x) => x.id === id);
      if (!task || task.status !== from) throw new Error(t.taskChanged(id));
      Object.assign(task, change);
    });
    changed();
    return { id };
  }
  const reject = (id: string, reason: string) => decide(id, { status: "rejected", reason: reason.trim(), decidedAt: Date.now() }, "new");

  const scanQuietly = () => void scan().catch((cause) => bb.log.warn(`tasks scan: ${cause instanceof Error ? cause.message : String(cause)}`));
  // The hub sends no event for a new report, so look twice an hour. Summaries
  // made here start their generation at once; this also retries a failed one.
  bb.background.schedule("tasks", "23,53 * * * *", scan);
  // Records what each source already holds before the first summary of this run.
  scanQuietly();
  settings.onChange((next, prev) => {
    setLanguage(next.language);
    changed();
    if (next.taskProjects !== prev.taskProjects) scanQuietly();
  });

  type Options = { force?: boolean; source?: SourceChoice };

  /** True when the request is answered from disk, so no job (and no network) is needed. */
  async function cached(id: string, kind: JobKind, options: Options): Promise<boolean> {
    const record = await store.record(id);
    if (!record || options.force) return false;
    return kind === "transcript" || record.summary !== undefined;
  }

  function enqueue(id: string, kind: JobKind, options: Options): Job {
    return jobs.add(id, kind, async (job, stage) => {
      const work = await mkdtemp(join(tmpdir(), "bb-youtube-"));
      try {
        const d = deps(stage);
        // For a summary --force redoes the summary; the transcript stays unless a source is named.
        const redo = options.force === true && (kind === "transcript" || options.source !== undefined);
        const { record, cached: hit } = await makeTranscript(d, id, work, { source: options.source, force: redo });
        job.cached = hit;
        if (kind === "summary" && (!record.summary || options.force)) {
          await makeSummary(d, record, work, await summaryOptions());
          void generator.scan(allSources.filter((s) => s.id === "youtube"));
        }
      } catch (cause) {
        bb.log.warn(`${kind} ${id}: ${cause instanceof Error ? cause.message : String(cause)}`);
        throw cause;
      } finally {
        // Video and audio never outlive the job.
        await rm(work, { recursive: true, force: true });
      }
    });
  }

  function item(record: VideoRecord): VideoItem {
    const { meta } = record;
    return {
      id: meta.id,
      title: meta.title,
      channel: meta.channel,
      uploadDate: meta.uploadDate,
      duration: meta.duration,
      source: record.transcript.label,
      summary: record.summary ?? null,
      job: jobs.get(meta.id),
    };
  }

  /** A video that has no files yet: only its job is known. */
  const pending = (job: Job): VideoItem => ({ id: job.id, title: job.id, channel: "", uploadDate: "", duration: 0, source: null, summary: null, job });

  async function videos(): Promise<VideoItem[]> {
    const records = await store.list();
    const known = new Set(records.map((r) => r.meta.id));
    return [...jobs.list().filter((j) => !known.has(j.id)).map(pending), ...records.map(item)];
  }

  bb.rpc.register(rpcContract, {
    async config() {
      const c = await settings.get();
      const chosen = new Set(parseProjects(c.taskProjects).map((p) => p.bbName));
      return {
        language: c.language === "ru" ? ("ru" as const) : ("en" as const),
        hub: await hubAvailable(),
        projects: (await bbProjects()).map((p) => ({ name: p.name, selected: chosen.has(p.name) })),
        shareRules: c.shareProjectRules,
      };
    },
    async overview({ days }) {
      const now = Date.now();
      const usageLog = await readFile(usageFile, "utf8").catch(() => "");
      return {
        ...(await collect(await sources(), days, now)),
        tasks: taskTotals((await tasks.read()).tasks),
        usage: spend(usageLog, now - days * 86_400_000),
      };
    },
    async tasks() {
      const state = await tasks.read();
      const failed = Object.entries(state.sources).flatMap(([key, s]) => (s.status === "error" ? [{ key, error: s.error ?? "" }] : []));
      return { tasks: [...state.tasks].sort(byScore), generating: generator.running(), failed };
    },
    list: async () => ({ videos: await videos() }),
    async video({ id }) {
      const record = await store.record(id);
      const job = jobs.get(id);
      return {
        video: record ? item(record) : job ? pending(job) : null,
        summary: await store.text(id, "summary.md"),
        transcript: await store.text(id, "transcript.md"),
      };
    },
    // Pictures travel over RPC, like the rest of the page, so they also load through remote access.
    async slide({ id, n }) {
      const data = await readFile(store.path(id, "slides", `${n}.jpg`)).catch(() => null);
      return { dataUrl: data ? `data:image/jpeg;base64,${data.toString("base64")}` : null };
    },
    async xReports() {
      try {
        return { reports: await hubReports(), error: null };
      } catch (cause) {
        bb.log.warn(`hub reports: ${cause instanceof Error ? cause.message : String(cause)}`);
        return { reports: [], error: t.hubDown };
      }
    },
    async add({ url, kind, force }) {
      const id = parseVideoId(url);
      if (!id) throw new Error(t.notAVideo);
      if (!(await cached(id, kind, { force }))) enqueue(id, kind, { force });
      return { id };
    },
  });

  // --- Owner actions --------------------------------------------------------

  // bb itself refuses a foreign Origin and non-JSON bodies on these routes. Requiring
  // an Origin at all keeps CLI-style callers out; it is not proof against a local
  // process that forges browser headers (bb has no such proof for plugins).
  // Newer than the pinned SDK types; tells an agent on another machine from the owner.
  const http = bb.http as typeof bb.http & { experimental_caller?: (c: unknown) => { kind: string } };
  const callerKind = http.experimental_caller && ((c: unknown) => http.experimental_caller!(c).kind);
  function ownerRoute<K extends keyof typeof ownerInputs>(name: K, action: (input: z.infer<(typeof ownerInputs)[K]>) => Promise<unknown>) {
    bb.http.route("POST", `/${name}`, async (c) => {
      if (!c.req.header("origin") || (callerKind?.(c) ?? "owner") !== "owner") return c.json({ ok: false, error: t.ownerOnly }, 403);
      try {
        await action(ownerInputs[name].parse(await c.req.json()) as z.infer<(typeof ownerInputs)[K]>);
        return c.json({ ok: true });
      } catch (cause) {
        return c.json({ ok: false, error: cause instanceof Error ? cause.message : String(cause) }, 400);
      }
    });
  }
  ownerRoute("take", ({ id }) => take(id));
  ownerRoute("reject", ({ id, reason }) => reject(id, reason));
  ownerRoute("restore", ({ id }) => decide(id, { status: "new", reason: null, decidedAt: null }, "rejected"));
  ownerRoute("projects", ({ projects: names, shareRules }) => chooseProjects(names, shareRules));

  // --- CLI ----------------------------------------------------------------

  const videoId = (input: string): string => {
    const id = parseVideoId(input);
    if (!id) throw new PluginCliError(t.cli.badUrl(input), { code: "bad_url", hint: t.cli.badUrlHint });
    return id;
  };

  async function describe(id: string, kind: JobKind, fromCache: boolean, json: boolean) {
    const record = await store.record(id);
    const job = jobs.get(id);
    const running = job && (job.state === "queued" || job.state === "running");
    const failed = !fromCache && job?.state === "error";
    const data = {
      id,
      state: running ? job.state : failed ? "error" : record ? "done" : "unknown",
      stage: running ? job.stage : null,
      error: failed ? job.error : null,
      cached: fromCache || (job?.kind === "transcript" && job.cached) || false,
      title: record?.meta.title ?? null,
      source: record?.transcript.label ?? null,
      transcript: record ? store.path(id, "transcript.md") : null,
      summary: record?.summary ? store.path(id, "summary.md") : null,
      usage: record?.summary?.usage ?? null,
      page: `/plugins/youtube/youtube/${id}`,
    };
    const lines: string[] = [`${id}${record ? ` · ${record.meta.title} (${record.meta.channel}, ${clock(record.meta.duration)})` : ""}`];
    if (running) lines.push(t.cli.running(job.stage, id));
    if (failed) lines.push(t.cli.error(job.error ?? ""));
    if (data.cached) lines.push(t.cli.cached);
    if (record) lines.push(`${t.cli.text}: ${record.transcript.label}`, `${t.cli.transcript}: ${data.transcript}`);
    if (data.summary) lines.push(t.cli.summary(data.summary, record!.summary!.slides), `${t.cli.tokens}: ${usageLine(record!.summary!.usage)}`, `${t.cli.page}: ${data.page}`);
    else if (!running && !failed && kind === "summary") lines.push(t.cli.noSummary);
    return { exitCode: failed || data.state === "unknown" ? 1 : 0, stdout: json ? JSON.stringify(data, null, 1) : lines.join("\n") };
  }

  const wait = { type: "duration" as const, defaultUnit: "s" as const, description: "How long to wait before returning (default 100s); the job goes on after that", default: DEFAULT_WAIT_MS };
  const json = { type: "boolean" as const, description: "Emit machine-readable JSON" };
  const force = { type: "boolean" as const, description: "Do the work again instead of using the cache" };
  const url = { name: "url", description: "YouTube video link or 11-character id", required: true };

  async function request(kind: JobKind, input: string, options: Options & { wait: number; json?: boolean }, signal?: AbortSignal) {
    const id = videoId(input);
    if (await cached(id, kind, options)) {
      log(`cache hit: ${kind} ${id}`);
      return describe(id, kind, true, options.json === true);
    }
    enqueue(id, kind, options);
    await jobs.wait(id, options.wait, signal);
    return describe(id, kind, false, options.json === true);
  }

  const downloads = new Map<ModelName, Promise<string | null>>();

  async function fetchModel(name: ModelName, waitMs: number, signal?: AbortSignal) {
    const target = modelPath(name);
    const chosen = (await settings.get()).whisperModel;
    const hint = chosen === target ? [] : [t.cli.modelSetting(target)];
    if (await exists(target)) return { exitCode: 0, stdout: [t.cli.modelPresent(target), ...hint].join("\n") };
    let running = downloads.get(name);
    if (!running) {
      running = download(modelUrl(name), target, MODELS[name].sha256, abort.signal)
        .then(() => null)
        .catch((cause) => (cause instanceof Error ? cause.message : String(cause)))
        .finally(() => downloads.delete(name));
      downloads.set(name, running);
    }
    let timer: NodeJS.Timeout | undefined;
    const still = new Promise<"running">((done) => {
      timer = setTimeout(() => done("running"), waitMs);
      signal?.addEventListener("abort", () => done("running"), { once: true });
    });
    const result = await Promise.race([running, still]);
    clearTimeout(timer);
    if (result === "running") return { exitCode: 0, stdout: t.cli.downloading(name, MODELS[name].size) };
    if (result) return { exitCode: 1, stdout: t.cli.error(result) };
    return { exitCode: 0, stdout: [t.cli.modelDownloaded(target), ...hint].join("\n") };
  }

  bb.cli.register(
    defineCli({
      name: "youtube",
      summary: "YouTube video → transcript, summary with slides and tasks for your projects",
      commands: {
        transcript: cliCommand({
          summary: "Transcript with timecodes (subtitles, else local whisper); cached per video",
          positionals: [url],
          options: {
            source: { type: "enum", values: ["auto", "subs", "whisper"], default: "auto", description: "auto: subtitles, then whisper" },
            force,
            wait,
            json,
          },
          run: (input, ctx) =>
            request("transcript", input.positionals.url!, { source: input.options.source as SourceChoice, force: input.options.force, wait: input.options.wait ?? DEFAULT_WAIT_MS, json: input.options.json }, ctx.signal),
        }),
        summary: cliCommand({
          summary: "Summary with slides (spends model tokens); makes the transcript first",
          positionals: [url],
          options: { force, wait, json },
          run: (input, ctx) => request("summary", input.positionals.url!, { force: input.options.force, wait: input.options.wait ?? DEFAULT_WAIT_MS, json: input.options.json }, ctx.signal),
        }),
        wait: cliCommand({
          summary: "Wait for a video's running job and show the result",
          positionals: [url],
          options: { wait, json },
          async run(input, ctx) {
            const id = videoId(input.positionals.url!);
            const job = await jobs.wait(id, input.options.wait ?? DEFAULT_WAIT_MS, ctx.signal);
            return describe(id, job?.kind ?? "transcript", false, input.options.json === true);
          },
        }),
        list: cliCommand({
          summary: "Videos in the cache, newest first",
          options: { json },
          async run(input) {
            const all = (await videos()).slice(0, 100);
            if (input.options.json) return { exitCode: 0, stdout: JSON.stringify(all, null, 1) };
            const lines = all.map((v) => `${v.id}  ${v.summary ? `${t.cli.listSummary}  ` : v.source ? `${t.cli.listText}  ` : `${v.job?.state ?? ""}  `}${v.uploadDate}  ${v.title}`);
            return { exitCode: 0, stdout: lines.join("\n") || t.cli.emptyList };
          },
        }),
        tasks: cliCommand({
          summary: "Task candidates made from summaries, best value per hour first (taking them is done on the page)",
          options: { status: { type: "enum", values: ["new", "taken", "rejected", "all"], default: "new", description: "Which tasks" }, json },
          async run(input) {
            const state = await tasks.read();
            const list = state.tasks.filter((x) => input.options.status === "all" || x.status === input.options.status).sort(byScore);
            if (input.options.json) return { exitCode: 0, stdout: JSON.stringify(list, null, 1) };
            const lines = list.map((x) => `${x.id}  ${x.status}  ${x.project}  ${x.size} ~${x.hours}${t.cli.hours}  ${x.type}: ${x.title}`);
            const running = generator.running();
            if (running.length) lines.push(t.cli.generating(running.join(", ")));
            if (!parseProjects((await settings.get()).taskProjects).length) lines.push(t.cli.noProjects);
            return { exitCode: 0, stdout: lines.join("\n") || t.cli.noTasks };
          },
        }),
        "tasks-import": cliCommand({
          summary: "Add a hand-made task list (JSON file) and mark its sources as processed",
          positionals: [{ name: "file", description: "tasks.json", required: true }],
          async run(input, ctx) {
            const raw = JSON.parse(await readFile(resolve(ctx.cwd ?? ".", input.positionals.file!), "utf8")) as unknown;
            const added = await tasks.update((s) => importTasks(s, raw, Date.now()));
            changed();
            return { exitCode: 0, stdout: t.cli.imported(added) };
          },
        }),
        "tasks-scan": cliCommand({
          summary: "Look for sources without tasks now (also runs on a schedule)",
          async run() {
            if (!parseProjects((await settings.get()).taskProjects).length) return { exitCode: 1, stdout: t.cli.noProjects };
            await scan();
            const running = generator.running();
            return { exitCode: 0, stdout: running.length ? t.cli.generating(running.join(", ")) : t.cli.nothingNew };
          },
        }),
        setup: cliCommand({
          summary: "Create the Python environment; --upgrade refreshes yt-dlp; --model downloads a whisper.cpp model",
          options: {
            upgrade: { type: "boolean", description: "Upgrade yt-dlp to the latest release" },
            model: { type: "enum", values: Object.keys(MODELS) as ModelName[], description: "Download this model: large-v3-turbo (1.6 GB) or base (148 MB)" },
            wait,
          },
          async run(input, ctx) {
            const name = input.options.model as ModelName | undefined;
            if (name) return fetchModel(name, input.options.wait ?? DEFAULT_WAIT_MS, ctx.signal);
            await ensureVenv(input.options.upgrade === true, abort.signal);
            const version = await run(YTDLP, ["--version"]);
            return { exitCode: 0, stdout: `yt-dlp ${version.stdout.trim()} (${YTDLP})` };
          },
        }),
        doctor: cliCommand({
          summary: "Check the programs and the whisper model the plugin needs",
          options: { json },
          async run(input) {
            const checks = await doctor((await settings.get()).whisperModel);
            const ok = checks.every((c) => c.path || !c.required);
            if (input.options.json) return { exitCode: ok ? 0 : 1, stdout: JSON.stringify(checks, null, 1) };
            const lines = checks.map((c) => `${c.path ? t.cli.ok : t.cli.missing}  ${c.name}${c.required ? "" : ` (${t.cli.optional})`}  ${c.path ?? c.hint}`);
            lines.push(ok ? t.cli.allGood : t.cli.somethingMissing);
            return { exitCode: ok ? 0 : 1, stdout: lines.join("\n") };
          },
        }),
      },
    }),
  );
}
