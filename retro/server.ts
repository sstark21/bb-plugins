// bb-plugin-retro: retrospectives over a project's bb threads.
//
// One retro run = one visible bb thread in the project. The thread reads a
// compact digest of recent threads (`bb retro digest`, built here so the agent
// never pulls multi-megabyte logs into its context; it also lists blocking review
// findings and fixes made soon after a merge, see sources.ts), looks for repeated
// mistakes and manual routine, and files 3–7 small proposals with
// `bb retro propose`. Each proposal is one deterministic text edit (append a
// line, insert after an anchor, replace an anchor, or create a small file).
// Only the owner applies, on the Retro page: agents propose (and may record a
// rejection) but get no command or rpc method that edits a file, pushes, widens
// the allowed roots or runs anything (see the «owner actions» section). Applying:
//   - a file tracked by git (or a new file git would track) is committed on a
//     per-run branch in a separate worktree, based on the repo's configured
//     base; `bb retro pr` pushes it and opens a PR;
//   - any other file (AGENTS.md excluded from git, ~/.bb/skills/…, a folder
//     that is not a repo) is edited in place with a backup for «Undo».
// Rejected proposals are remembered and fed back to the next run, and a
// proposal with the same file + text is refused at submit time.
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { localRefs } from "./local-refs";
import { cut, findFixes, isReviewTitle, LOG_ARGS, parseFindings, parseUnits, prKey, renderFindings, renderFixes, rulePattern, splitBlocks, type Finding } from "./sources";
import { pickStrings } from "./strings";
import { RETRO_TITLE_RE, SIGNAL_RE } from "./words";

// ---------------------------------------------------------------- schemas

const CATEGORIES = ["navigation", "check", "standards", "instructions", "skill", "tooling", "access", "automation"] as const;
const OPS = ["append", "insert_after", "replace", "create"] as const;
const STATUSES = ["pending", "applied", "rejected", "failed"] as const;

/** Proof of one occurrence: a bb thread, or a commit or PR that fixed it. */
export const evidenceSchema = z
  .object({
    threadId: z.string().regex(/^thr_[a-z0-9]+$/).optional(),
    /** "#123", a commit sha or a PR URL. */
    ref: z.string().regex(/^(#\d+|[0-9a-f]{7,40}|https:\/\/\S+)$/).optional(),
    note: z.string().trim().max(300).default(""),
  })
  .refine((e) => e.threadId || e.ref, { message: "needs threadId or ref (#N, commit sha, PR URL)" });
const evidenceName = (e: z.infer<typeof evidenceSchema>): string => [e.threadId, e.ref].filter(Boolean).join(" ");

/** What a retro thread submits. Bounded so one proposal stays "one line". */
const proposalInputSchema = z.object({
  title: z.string().trim().min(3).max(140),
  category: z.enum(CATEGORIES),
  /** Why: the repeated problem, how often, what the edit changes. */
  rationale: z.string().trim().min(10).max(1500),
  evidence: z.array(evidenceSchema).min(1).max(10),
  /** Absolute path, or "~/" relative to home. */
  file: z.string().trim().min(2).max(500),
  op: z.enum(OPS),
  /** Exact text that occurs once in the file (insert_after, replace). */
  anchor: z.string().max(1000).optional(),
  text: z.string().min(1).max(4000),
  /** English commit subject for git targets, ≤ 60 chars, no Linear key. */
  subject: z.string().trim().min(5).max(60).optional(),
});
type ProposalInput = z.infer<typeof proposalInputSchema>;

const proposalSchema = proposalInputSchema.extend({
  id: z.string(),
  runId: z.string(),
  projectId: z.string(),
  createdAt: z.number(),
  status: z.enum(STATUSES),
  decidedAt: z.number().nullable(),
  reason: z.string().nullable(),
  /** Where the edit went: "direct" (in place, backup kept) or "branch". */
  mode: z.enum(["direct", "branch"]).nullable(),
  branch: z.string().nullable(),
  commit: z.string().nullable(),
  error: z.string().nullable(),
});
export type Proposal = z.infer<typeof proposalSchema>;

const runSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  threadId: z.string().nullable(),
  createdAt: z.number(),
  days: z.number(),
  /** Per-repo branches this run committed to, with their PR if opened. */
  branches: z.array(z.object({ repo: z.string(), branch: z.string(), base: z.string(), worktree: z.string(), prUrl: z.string().nullable() })),
});
export type Run = z.infer<typeof runSchema>;

const repoConfigSchema = z.object({
  /** Base branch name on origin, e.g. "deploy-machine". Never an option to git. */
  base: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9._/-]*$/, "not a branch name"),
});
type RepoConfig = z.infer<typeof repoConfigSchema>;

const projectSchema = z.object({ id: z.string(), name: z.string(), paths: z.array(z.string()) });

export const rpcContract = defineRpcContract({
  overview: {
    input: z.null(),
    output: z.object({
      projects: z.array(projectSchema),
      runs: z.array(runSchema),
      proposals: z.array(proposalSchema),
      roots: z.array(z.string()),
    }),
  },
  reject: { input: z.object({ id: z.string(), reason: z.string().max(500).nullable() }), output: proposalSchema },
  startRun: { input: z.object({ projectId: z.string(), days: z.number().int().min(1).max(60) }), output: runSchema },
});

/**
 * What only the owner may do, as the page's HTTP routes (`POST <plugin>/http/<name>`).
 * Deliberately not rpc: `bb plugin rpc call` would let any agent call those.
 */
export const ownerInputs = {
  apply: z.object({ id: z.string() }),
  undo: z.object({ id: z.string() }),
  pr: z.object({ runId: z.string(), repo: z.string() }),
  roots: z.object({ add: z.string().min(1).optional(), remove: z.string().min(1).optional() }),
};
// ---------------------------------------------------------------- PR text

const PR_BODY = [
  "<!-- Retro {run} ({date}): small edits to agent instructions and docs, each approved one by one. -->",
  "",
  "## What",
  "",
  "A retro over {days} days of bb threads. One commit per edit, each approved by the user.",
  "",
  "{items}",
  "",
  "## Evidence",
  "",
  "The bb threads, PRs and commits where the problem repeated are listed with each edit.",
  "",
  "## Checked",
  "",
  "Not checked: the effect of the edits on agents in later sessions.",
].join("\n");

/** `{run}`, `{date}`, `{days}` and `{items}`; a template without `{items}` gets them at the end. */
export function prBody(template: string, values: { run: string; date: string; days: number; items: string }): string {
  const base = template.trim() || PR_BODY;
  const full = base.includes("{items}") ? base : `${base}\n\n{items}`;
  return full.replace(/\{(run|date|days|items)\}/g, (_, key: keyof typeof values) => String(values[key]));
}

// ---------------------------------------------------------------- helpers

const HOME = os.homedir();
const cliPath = process.env.BB_CLI || "bb";
const MAX_RETURN = 200_000;

function expandHome(p: string): string {
  return p === "~" ? HOME : p.startsWith("~/") ? path.join(HOME, p.slice(2)) : p;
}
function newId(prefix: string): string {
  return `${prefix}_${randomBytes(5).toString("hex")}`;
}
function fingerprint(file: string, text: string): string {
  const norm = text.toLowerCase().replace(/\s+/g, " ").trim();
  return createHash("sha1").update(`${path.resolve(expandHome(file))}\n${norm}`).digest("hex");
}
function today(): string {
  return new Date().toISOString().slice(0, 10);
}
function errText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Environment for CLI calls. Thread context is removed, so bb treats them as the
 * user's own. The bb server has only BB_SERVER_PORT, which the CLI does not read:
 * without a URL it would talk to whatever bb listens on the default port.
 */
export function userEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...base };
  for (const key of ["BB_THREAD_ID", "BB_ENVIRONMENT_ID", "BB_PROJECT_ID", "BB_THREAD_STORAGE"]) delete env[key];
  if (!env.BB_SERVER_URL && env.BB_SERVER_PORT) env.BB_SERVER_URL = `http://127.0.0.1:${env.BB_SERVER_PORT}`;
  return env;
}

function run(file: string, args: string[], opts: { cwd?: string; timeout?: number; input?: string } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      { cwd: opts.cwd, timeout: opts.timeout ?? 120_000, maxBuffer: 64 * 1024 * 1024, env: userEnv() },
      (error, stdout, stderr) => {
        if (error) reject(new Error(`${path.basename(file)} ${args.slice(args[0] === "-c" ? 2 : 0).slice(0, 2).join(" ")}: ${stderr?.toString().trim() || error.message}`));
        else resolve(stdout.toString());
      },
    );
    if (opts.input !== undefined) child.stdin?.end(opts.input);
  });
}
// No hooks: nothing a repo or a proposed file contains runs while retro works.
const git = (cwd: string, args: string[], timeout?: number) => run("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd, timeout });
/** The new file content for one edit. Throws when the anchor is not unique. */
export function applyEdit(current: string | null, p: Pick<ProposalInput, "op" | "anchor" | "text">): string {
  const text = p.text.replace(/\r\n/g, "\n");
  if (p.op === "create") {
    if (current !== null) throw new Error("file already exists; use append or insert_after");
    return text.endsWith("\n") ? text : `${text}\n`;
  }
  if (current === null) throw new Error("file does not exist; use op create");
  if (p.op === "append") {
    const base = current.length === 0 || current.endsWith("\n") ? current : `${current}\n`;
    return `${base}${text}${text.endsWith("\n") ? "" : "\n"}`;
  }
  const anchor = p.anchor ?? "";
  if (!anchor) throw new Error(`op ${p.op} needs an anchor`);
  const first = current.indexOf(anchor);
  if (first < 0) throw new Error("anchor not found in the file (it must match exactly)");
  if (current.indexOf(anchor, first + 1) >= 0) throw new Error("anchor occurs more than once; make it longer");
  if (p.op === "replace") return current.slice(0, first) + text + current.slice(first + anchor.length);
  // insert_after: new line(s) after the line that ends the anchor.
  let end = first + anchor.length;
  const nl = current.indexOf("\n", end - (anchor.endsWith("\n") ? 1 : 0));
  end = nl < 0 ? current.length : nl + 1;
  const head = current.slice(0, end);
  const glue = head.endsWith("\n") || head.length === 0 ? "" : "\n";
  return `${head}${glue}${text}${text.endsWith("\n") ? "" : "\n"}${current.slice(end)}`;
}

async function readOrNull(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw cause;
  }
}

/** Where a write to p really lands: symlinks resolved, also for a file not created yet. */
async function realTarget(p: string): Promise<string> {
  try {
    return await realpath(p);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
    if (await lstat(p).then(() => true, () => false)) throw new Error(`${p} is a dangling symlink`);
    const parent = path.dirname(p);
    return parent === p ? p : path.join(await realTarget(parent), path.basename(p));
  }
}
const inside = (file: string, root: string): boolean => file === root || file.startsWith(root + path.sep);

/** Nearest existing directory at or above p. */
function existingDir(p: string): string {
  let dir = path.dirname(p);
  while (!existsSync(dir) && dir !== path.dirname(dir)) dir = path.dirname(dir);
  return dir;
}

/** Repo top level and whether git tracks (or would track) the file. */
async function gitTarget(file: string): Promise<{ top: string; rel: string } | null> {
  const dir = existingDir(file);
  let top: string;
  try {
    top = (await git(dir, ["rev-parse", "--show-toplevel"])).trim();
  } catch {
    return null;
  }
  const rel = path.relative(top, file);
  if (rel.startsWith("..")) return null;
  try {
    await git(top, ["ls-files", "--error-unmatch", "--", rel]);
    return { top, rel };
  } catch {
    /* untracked: tracked-to-be unless ignored */
  }
  if (existsSync(file)) return null; // exists but untracked → local-only file
  try {
    await git(top, ["check-ignore", "-q", "--", rel]);
    return null; // ignored (e.g. .git/info/exclude)
  } catch {
    return { top, rel };
  }
}

// ---------------------------------------------------------------- digest

type ThreadRow = { id: string; title: string | null; status: string; parentThreadId: string | null; createdAt: number; updatedAt: number; archivedAt: number | null };

/** Compact view of one thread log: user turns, signal lines, final answer. */
export function digestLog(log: string, opts: { userChars: number; maxUser: number; maxSignals: number }): string[] {
  const blocks = splitBlocks(log);
  const out: string[] = [];
  const users = blocks.filter((b) => b.kind === "User");
  let shown = 0;
  for (const b of users) {
    const text = b.body.join("\n").trim();
    if (!text) continue;
    const fromThread = /^\[bb message from thread:(thr_[a-z0-9]+)\]/.exec(text);
    const automation = /^\[bb automation/.test(text);
    const system = /^\[bb system\]/.test(text);
    if (shown >= opts.maxUser) continue;
    shown++;
    if (system) out.push(`  • bb: ${cut(text.replace("[bb system]", ""), 160)}`);
    else if (fromThread) out.push(`  • msg from ${fromThread[1]}: ${cut(text.replace(fromThread[0], ""), 160)}`);
    else out.push(`  • ${automation ? "automation" : "USER"}: ${cut(text, opts.userChars)}`);
  }
  if (users.length > shown) out.push(`  • … ${users.length - shown} more user turns`);
  const stops = blocks.filter((b) => /stopped|interrupted/i.test(b.kind) || b.body.some((l) => /Stopped manually/i.test(l))).length;
  if (stops) out.push(`  ! stopped manually: ${stops}×`);
  const signals: string[] = [];
  for (const b of blocks) {
    if (b.kind !== "Assistant") continue;
    for (const l of b.body) {
      if (signals.length >= opts.maxSignals) break;
      if (l.trim().length > 12 && SIGNAL_RE.test(l)) signals.push(`  ~ ${cut(l, 200)}`);
    }
  }
  out.push(...signals);
  const last = [...blocks].reverse().find((b) => b.kind === "Assistant");
  if (last) out.push(`  = final: ${cut(last.body.join(" "), 500)}`);
  return out;
}

// ---------------------------------------------------------------- plugin

export default async function retroPlugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    language: {
      type: "select",
      label: "Language",
      description: "Language of the Retro page and of the proposals retro runs write.",
      options: ["en", "ru"],
      experimental_optionLabels: { en: "English", ru: "Russian" },
      default: "en",
    },
    runNotes: {
      type: "string",
      label: "Notes for every retro run",
      description: "Appended to the prompt of each run, for example other instruction files to read.",
      experimental_multiline: true,
      default: "",
    },
    rulePattern: {
      type: "string",
      label: "Your rule names",
      description: "A regular expression. Review findings that name the same match are grouped together.",
      default: "",
    },
    commitSuffix: {
      type: "string",
      label: "Suffix for commit subjects and PR titles",
      description: "For repositories with a convention. {date} becomes today's date.",
      default: "",
    },
    prBody: {
      type: "string",
      label: "PR description template",
      description: "Empty uses the built-in text. Placeholders: {items}, {run}, {date}, {days}.",
      experimental_multiline: true,
      default: "",
    },
  });
  let config = await settings.get();
  settings.onChange((next) => {
    config = next;
  });
  const text = () => pickStrings(config.language);
  const commitSuffix = () => (config.commitSuffix.trim() ? ` ${config.commitSuffix.trim().replaceAll("{date}", today())}` : "");

  const db = bb.storage.database();
  bb.storage.migrate(db, [
    `CREATE TABLE runs (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, created_at INTEGER NOT NULL, data TEXT NOT NULL)`,
    `CREATE TABLE proposals (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, project_id TEXT NOT NULL, fingerprint TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, data TEXT NOT NULL)`,
    `CREATE INDEX proposals_project ON proposals(project_id, status)`,
    `CREATE INDEX proposals_fp ON proposals(fingerprint)`,
    `CREATE TABLE config (key TEXT PRIMARY KEY, data TEXT NOT NULL)`,
  ]);
  const workDir = path.join(path.dirname(db.name), "work");

  // --- persistence
  const saveRun = (r: Run) =>
    db.prepare(`INSERT INTO runs (id, project_id, created_at, data) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data`).run(r.id, r.projectId, r.createdAt, JSON.stringify(r));
  const getRun = (id: string): Run | null => {
    const row = db.prepare(`SELECT data FROM runs WHERE id = ?`).get(id) as { data: string } | undefined;
    return row ? runSchema.parse(JSON.parse(row.data)) : null;
  };
  const listRuns = (projectId?: string, limit = 50): Run[] =>
    (
      (projectId
        ? db.prepare(`SELECT data FROM runs WHERE project_id = ? ORDER BY created_at DESC LIMIT ?`).all(projectId, limit)
        : db.prepare(`SELECT data FROM runs ORDER BY created_at DESC LIMIT ?`).all(limit)) as { data: string }[]
    ).map((r) => runSchema.parse(JSON.parse(r.data)));
  const saveProposal = (p: Proposal) =>
    db
      .prepare(
        `INSERT INTO proposals (id, run_id, project_id, fingerprint, status, created_at, data) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET status = excluded.status, data = excluded.data`,
      )
      .run(p.id, p.runId, p.projectId, fingerprint(p.file, p.text), p.status, p.createdAt, JSON.stringify(p));
  const getProposal = (id: string): Proposal => {
    const row = db.prepare(`SELECT data FROM proposals WHERE id = ?`).get(id) as { data: string } | undefined;
    if (!row) throw new Error(`proposal ${id} not found`);
    return proposalSchema.parse(JSON.parse(row.data));
  };
  const listProposals = (filter: { projectId?: string; runId?: string; status?: string }, limit = 500): Proposal[] => {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (filter.projectId) (where.push("project_id = ?"), args.push(filter.projectId));
    if (filter.runId) (where.push("run_id = ?"), args.push(filter.runId));
    if (filter.status) (where.push("status = ?"), args.push(filter.status));
    const sql = `SELECT data FROM proposals ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT ?`;
    return (db.prepare(sql).all(...args, limit) as { data: string }[]).map((r) => proposalSchema.parse(JSON.parse(r.data)));
  };
  const getConfig = <T>(key: string, fallback: T): T => {
    const row = db.prepare(`SELECT data FROM config WHERE key = ?`).get(key) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as T) : fallback;
  };
  const setConfig = (key: string, value: unknown) =>
    db.prepare(`INSERT INTO config (key, data) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data`).run(key, JSON.stringify(value));
  const repoConfigs = () => getConfig<Record<string, RepoConfig>>("repos", {});
  const extraRoots = () => getConfig<string[]>("roots", []);

  // --- projects
  type ProjectInfo = z.infer<typeof projectSchema>;
  type ProjectRow = { id: string; name: string; sources?: { path?: string; hostId?: string; isDefault?: boolean }[] };
  const toProject = (p: ProjectRow): ProjectInfo => ({ id: p.id, name: p.name, paths: (p.sources ?? []).map((s) => s.path).filter((x): x is string => !!x) });
  const projectRow = async (projectId: string) => (await bb.sdk.projects.get({ projectId })) as unknown as ProjectRow;
  const project = async (projectId: string): Promise<ProjectInfo> => toProject(await projectRow(projectId));
  const projects = async (): Promise<ProjectInfo[]> => ((await bb.sdk.projects.list()) as unknown as ProjectRow[]).map(toProject);

  /** Files a proposal may touch: the project's checkout, ~/.bb, configured roots. */
  async function allowedRoots(projectId: string): Promise<string[]> {
    const p = await project(projectId);
    return [...new Set([...p.paths, path.join(HOME, ".bb"), path.join(HOME, ".claude"), ...extraRoots()].map((r) => path.resolve(expandHome(r))))];
  }
  /** The real path of an editable file, so the card never names a symlink while the edit lands elsewhere. */
  async function checkPath(projectId: string, file: string): Promise<string> {
    if (!path.isAbsolute(expandHome(file))) throw new Error(`file must be absolute or start with ~/: ${file}`);
    const abs = await realTarget(path.resolve(expandHome(file)));
    const roots = await Promise.all((await allowedRoots(projectId)).map((r) => realTarget(r)));
    if (!roots.some((r) => inside(abs, r)))
      throw new Error(`${abs} is outside the allowed roots (${roots.join(", ")}); ${text().ownerAddsRoot}`);
    if (abs.split(path.sep).includes(".git")) throw new Error("edits inside .git are not allowed");
    return abs;
  }

  // --- threads and digest
  async function threadRows(projectId: string): Promise<ThreadRow[]> {
    // The list returns one page at a time, so read every page.
    const all = async (archived: boolean) => {
      const rows: ThreadRow[] = [];
      for (let offset = 0; ; offset += 200) {
        const page = (await bb.sdk.threads.list({ projectId, archived, limit: 200, offset })) as unknown as ThreadRow[];
        rows.push(...page);
        if (page.length < 200) return rows;
      }
    };
    const [live, archived] = await Promise.all([all(false), all(true)]);
    const seen = new Map<string, ThreadRow>();
    for (const t of [...live, ...archived]) seen.set(t.id, t);
    return [...seen.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  const threadLog = (id: string) => run(cliPath, ["thread", "log", id, "--format", "minimal", "--all"], { timeout: 120_000 });

  async function reviewSection(threads: ThreadRow[], days: number): Promise<string[]> {
    const findings: Finding[] = [];
    let decisions = 0;
    let failed = 0;
    // A week can hold 100+ review threads and one log takes seconds on a busy
    // machine: read a few at a time (their logs are small).
    const results: (ReturnType<typeof parseFindings> | null)[] = new Array(threads.length).fill(null);
    let next = 0;
    await Promise.all(
      Array.from({ length: 6 }, async () => {
        for (let i = next++; i < threads.length; i = next++) {
          try {
            results[i] = parseFindings(await threadLog(threads[i]!.id));
          } catch (cause) {
            failed++;
            bb.log.warn(`review log ${threads[i]!.id}: ${errText(cause)}`);
          }
        }
      }),
    );
    threads.forEach((t, i) => {
      const found = results[i];
      if (!found) return;
      decisions += found.decisions;
      const date = new Date(t.updatedAt).toISOString().slice(5, 10);
      findings.push(...found.blocking.map((text) => ({ threadId: t.id, pr: prKey(t.title, t.id), date, text })));
    });
    const lines = renderFindings(findings, { days, threads: threads.length, decisions, rules: rulePattern(config.rulePattern) });
    if (failed) lines.splice(2, 0, `${failed} review logs could not be read.`);
    return lines;
  }

  /** Fixes on the repo's base branch as last fetched; the repo is only read. */
  async function fixSection(projectPath: string | undefined, days: number, fixDays: number): Promise<string[]> {
    if (!projectPath) return [];
    try {
      const top = (await git(projectPath, ["rev-parse", "--show-toplevel"])).trim();
      const base = repoConfigs()[top]?.base ?? (await defaultBase(top));
      const ref = await git(top, ["rev-parse", "--verify", "-q", `origin/${base}`]).then(() => `origin/${base}`, () => "HEAD");
      const since = Date.now() - days * 86_400_000;
      const out = await git(top, [...LOG_ARGS, `--since=${new Date(since - fixDays * 86_400_000).toISOString()}`, ref]);
      const units = parseUnits(out);
      const remote = await git(top, ["remote", "get-url", "origin"]).then((u) => u.trim(), () => "");
      const repo = /github\.com[:/]([^/]+\/[^/]+?)(\.git)?$/.exec(remote)?.[1];
      return renderFixes(units, findFixes(units, { since, fixDays }), { days, fixDays, ref, prUrl: repo ? `https://github.com/${repo}/pull/` : null });
    } catch (cause) {
      return [`# Fixes after merge: unavailable (${cut(errText(cause), 200)})`, ""];
    }
  }

  async function digest(projectId: string, days: number, opts: { threadIds?: string[]; maxThreads: number; userChars: number; fixDays: number }): Promise<string> {
    const since = Date.now() - days * 86_400_000;
    const all = await threadRows(projectId);
    const ownThreads = new Set(listRuns(projectId, 200).map((r) => r.threadId).filter(Boolean));
    const picked = (opts.threadIds?.length ? all.filter((t) => opts.threadIds!.includes(t.id)) : all.filter((t) => t.updatedAt >= since))
      .filter((t) => !ownThreads.has(t.id) && !RETRO_TITLE_RE.test(t.title ?? ""))
      .slice(0, opts.maxThreads);
    const titles = new Map(all.map((t) => [t.id, t.title ?? ""]));
    // The two extra sources come first so the size cap cannot cut them off.
    // A digest of named threads is about those threads only.
    const extra: string[] = [];
    if (!opts.threadIds?.length) {
      const reviews = all.filter((t) => t.updatedAt >= since && isReviewTitle(t.title)).slice(0, 300);
      if (reviews.length) extra.push(...(await reviewSection(reviews, days)));
      extra.push(...(await fixSection((await project(projectId)).paths[0], days, opts.fixDays)));
    }
    const lines = [
      `# Digest: project ${projectId}, ${picked.length} threads updated in the last ${days} d (of ${all.length} total)`,
      `Legend: USER = the user's own message; msg from = another thread (child report or orchestrator); bb = bb system notice; ~ = assistant line with a signal word; ! = event; = final answer.`,
      `Full log of one thread: bb thread log <id> --format minimal --all > "$BB_THREAD_STORAGE/<id>.log" and read it in parts.`,
      "",
      ...extra,
      ...(extra.length ? ["# Threads", ""] : []),
    ];
    for (const t of picked) {
      let body: string[];
      try {
        // Sequential on purpose: one bb process at a time keeps memory flat.
        const log = await threadLog(t.id);
        const big = log.length > 400_000;
        body = digestLog(log, { userChars: opts.userChars, maxUser: big ? 60 : 25, maxSignals: big ? 25 : 10 });
        if (big) body.unshift(`  (long log: ${(log.length / 1e6).toFixed(1)} MB)`);
      } catch (cause) {
        body = [`  (log unavailable: ${cut(errText(cause), 200)})`];
      }
      const parent = t.parentThreadId ? ` ← ${t.parentThreadId} «${cut(titles.get(t.parentThreadId) ?? "", 40)}»` : "";
      lines.push(`## ${t.id} «${t.title ?? ""}» ${t.archivedAt ? "archived" : t.status} ${new Date(t.updatedAt).toISOString().slice(0, 10)}${parent}`, ...body, "");
    }
    const text = lines.join("\n");
    return text.length > MAX_RETURN ? `${text.slice(0, MAX_RETURN)}\n… (cut at ${MAX_RETURN} chars: pass --max-threads or --thread)` : text;
  }

  // --- runs
  function runPrompt(r: Run, paths: string[]): string {
    const prompt = text().runPrompt({ id: r.id, projectName: r.projectName, projectId: r.projectId, paths: paths.join(", ") || "—", days: r.days });
    const notes = config.runNotes.trim();
    return notes ? `${prompt}\n\n${notes}` : prompt;
  }

  async function startRun(projectId: string, days: number, extra: { provider?: string; model?: string; hereThreadId?: string } = {}): Promise<Run> {
    const row = await projectRow(projectId);
    const p = toProject(row);
    const r: Run = { id: newId("run"), projectId, projectName: p.name, threadId: extra.hereThreadId ?? null, createdAt: Date.now(), days, branches: [] };
    saveRun(r);
    if (extra.hereThreadId) return r;
    // Read-only work: run in the project's own checkout, no new worktree.
    const source = row.sources?.find((s) => s.isDefault && s.path) ?? row.sources?.find((s) => s.path);
    const spawned = await bb.sdk.threads.spawn({
      projectId,
      title: text().threadTitle(p.name, today()),
      prompt: runPrompt(r, p.paths),
      environment: source ? { type: "host", hostId: source.hostId!, workspace: { type: "unmanaged", path: source.path! } } : { type: "project-default" },
      ...(extra.provider ? { providerId: extra.provider } : {}),
      ...(extra.model ? { model: extra.model } : {}),
    });
    r.threadId = spawned.id;
    saveRun(r);
    return r;
  }

  async function submit(runId: string, inputs: unknown[]): Promise<{ added: Proposal[]; skipped: { title: string; why: string }[] }> {
    const r = getRun(runId);
    if (!r) throw new Error(`run ${runId} not found (bb retro runs)`);
    const added: Proposal[] = [];
    const skipped: { title: string; why: string }[] = [];
    for (const raw of inputs) {
      const parsed = proposalInputSchema.safeParse(raw);
      const title = typeof (raw as { title?: unknown })?.title === "string" ? (raw as { title: string }).title : "?";
      if (!parsed.success) {
        skipped.push({ title, why: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
        continue;
      }
      const input = parsed.data;
      if ((input.op === "insert_after" || input.op === "replace") && !input.anchor) {
        skipped.push({ title, why: `op ${input.op} needs anchor` });
        continue;
      }
      try {
        const abs = await checkPath(r.projectId, input.file);
        // Dry run against the current file, so a bad anchor fails now, not on Apply.
        if ((await gitTarget(abs)) === null) applyEdit(await readOrNull(abs), input);
      } catch (cause) {
        skipped.push({ title, why: errText(cause) });
        continue;
      }
      const fp = fingerprint(input.file, input.text);
      const dup = db.prepare(`SELECT status, data FROM proposals WHERE fingerprint = ? AND status != 'failed' LIMIT 1`).get(fp) as { status: string } | undefined;
      if (dup) {
        skipped.push({ title, why: `same file and text already ${dup.status}` });
        continue;
      }
      const p: Proposal = {
        ...input,
        file: await checkPath(r.projectId, input.file),
        id: newId("rp"),
        runId,
        projectId: r.projectId,
        createdAt: Date.now() + added.length,
        status: "pending",
        decidedAt: null,
        reason: null,
        mode: null,
        branch: null,
        commit: null,
        error: null,
      };
      saveProposal(p);
      added.push(p);
    }
    return { added, skipped };
  }

  // --- apply
  const locks = new Map<string, Promise<unknown>>();
  /** Serialize work per key (a repo or a file) so two clicks never race git. */
  function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = locks.get(key) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    locks.set(key, next);
    return next;
  }

  async function defaultBase(top: string): Promise<string> {
    try {
      return (await git(top, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])).trim().replace(/^origin\//, "");
    } catch {
      return "main";
    }
  }

  async function branchFor(r: Run, top: string): Promise<Run["branches"][number]> {
    const have = r.branches.find((b) => b.repo === top);
    if (have && existsSync(have.worktree) && !have.prUrl) return have;
    if (have?.prUrl) throw new Error(`PR for this run is already open (${have.prUrl}); start a new run for more edits`);
    const base = repoConfigs()[top]?.base ?? (await defaultBase(top));
    const branch = `retro/${today()}-${r.id.slice(4, 10)}`;
    const worktree = path.join(workDir, `${r.id}-${createHash("sha1").update(top).digest("hex").slice(0, 8)}`);
    await mkdir(workDir, { recursive: true });
    await git(top, ["fetch", "origin", base], 180_000);
    await git(top, ["worktree", "add", "-b", branch, worktree, `origin/${base}`], 180_000);
    const entry = { repo: top, branch, base, worktree, prUrl: null };
    r.branches = [...r.branches.filter((b) => b.repo !== top), entry];
    saveRun(r);
    return entry;
  }

  function backupPath(id: string): string {
    return path.join(workDir, "backups", `${id}.orig`);
  }

  async function apply(id: string): Promise<Proposal> {
    const p = getProposal(id);
    if (p.status === "applied") return p;
    if (p.status === "rejected") throw new Error("proposal was rejected; it is kept so it is not offered again");
    const file = await checkPath(p.projectId, p.file);
    if (file !== p.file) throw new Error(`${p.file} now points to ${file}: reject this proposal and propose the edit again`);
    const target = await gitTarget(file);
    const key = target?.top ?? file;
    return serial(key, async () => {
      try {
        if (!target) {
          const current = await readOrNull(file);
          const next = applyEdit(current, p);
          await mkdir(path.dirname(backupPath(id)), { recursive: true });
          await writeFile(backupPath(id), current === null ? "" : current, "utf8");
          await writeFile(`${backupPath(id)}.meta`, JSON.stringify({ existed: current !== null, written: next }), "utf8");
          await mkdir(path.dirname(file), { recursive: true });
          await writeFile(file, next, "utf8");
          Object.assign(p, { status: "applied", mode: "direct", error: null });
        } else {
          const r = getRun(p.runId);
          if (!r) throw new Error(`run ${p.runId} not found`);
          const b = await branchFor(r, target.top);
          const wtFile = path.join(b.worktree, target.rel);
          if (!inside(await realTarget(wtFile), await realTarget(b.worktree))) throw new Error(`${target.rel} on origin/${b.base} is a symlink out of the repo`);
          const next = applyEdit(await readOrNull(wtFile), p);
          await mkdir(path.dirname(wtFile), { recursive: true });
          await writeFile(wtFile, next, "utf8");
          await git(b.worktree, ["add", "--", target.rel]);
          const common = (await git(target.top, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).trim();
          const diff = await git(b.worktree, ["diff", "--cached", "--no-ext-diff", "-U0"]);
          const refs = localRefs((await readOrNull(path.join(common, "info", "exclude"))) ?? "", diff);
          if (refs.length) {
            await git(b.worktree, ["reset", "-q", "HEAD", "--", target.rel]);
            await git(b.worktree, ["checkout", "-q", "--", target.rel]).catch(() => rm(wtFile, { force: true }));
            throw new Error(`the text names a local-only file that never reaches origin: ${cut(refs.join("; "), 300)}`);
          }
          const subject = `${p.subject ?? "Agent instructions: retro fix"}${commitSuffix()}`;
          const evidence = p.evidence.map((e) => `- ${evidenceName(e)}${e.note ? `: ${e.note}` : ""}`).join("\n");
          await git(b.worktree, ["commit", "-q", "-m", subject, "-m", `Retro proposal ${p.id}.\n\n${evidence}`]);
          const sha = (await git(b.worktree, ["rev-parse", "--short", "HEAD"])).trim();
          Object.assign(p, { status: "applied", mode: "branch", branch: b.branch, commit: sha, error: null });
        }
        p.decidedAt = Date.now();
      } catch (cause) {
        p.error = errText(cause);
        saveProposal(p);
        throw cause;
      }
      saveProposal(p);
      return p;
    });
  }

  async function undo(id: string): Promise<Proposal> {
    const p = getProposal(id);
    if (p.status !== "applied") throw new Error("only applied proposals can be undone");
    if (p.mode === "branch") {
      const r = getRun(p.runId);
      const b = r?.branches.find((x) => x.branch === p.branch);
      if (!r || !b || b.prUrl || !existsSync(b.worktree)) throw new Error("the branch is already pushed or gone; revert it in the PR instead");
      await serial(b.repo, async () => {
        const head = (await git(b.worktree, ["rev-parse", "--short", "HEAD"])).trim();
        if (head === p.commit) await git(b.worktree, ["reset", "-q", "--hard", "HEAD~1"]);
        else await git(b.worktree, ["revert", "--no-edit", p.commit!]);
      });
    } else {
      const meta = JSON.parse(await readFile(`${backupPath(id)}.meta`, "utf8")) as { existed: boolean; written: string };
      const now = await readOrNull(p.file);
      if (now !== meta.written) throw new Error("the file changed after the edit; undo it by hand");
      if (meta.existed) await writeFile(p.file, await readFile(backupPath(id), "utf8"), "utf8");
      else await rm(p.file, { force: true });
    }
    Object.assign(p, { status: "pending", mode: null, branch: null, commit: null, decidedAt: null });
    saveProposal(p);
    return p;
  }

  function reject(id: string, reason: string | null): Proposal {
    const p = getProposal(id);
    if (p.status === "applied") throw new Error("proposal is applied; undo it first");
    Object.assign(p, { status: "rejected", reason: reason?.trim() || null, decidedAt: Date.now() });
    saveProposal(p);
    return p;
  }

  async function openPr(runId: string, repo: string): Promise<string> {
    const r = getRun(runId);
    const b = r?.branches.find((x) => x.repo === repo);
    if (!r || !b) throw new Error("this run has no branch for that repo");
    if (b.prUrl) return b.prUrl;
    return serial(repo, async () => {
      const applied = listProposals({ runId }).filter((p) => p.branch === b.branch && p.status === "applied").reverse();
      if (!applied.length) throw new Error("no applied proposals on the branch");
      await git(b.worktree, ["push", "-u", "origin", b.branch], 180_000);
      const items = applied.map((p) => `- **${p.title}** — \`${path.relative(repo, p.file)}\` (${p.commit})\n  ${cut(p.rationale, 400)}\n  Evidence: ${p.evidence.map(evidenceName).join(", ")}`);
      const body = prBody(config.prBody, { run: r.id, date: today(), days: r.days, items: items.join("\n") });
      const title = applied.length === 1 ? `${applied[0]!.subject ?? "Retro fix"}${commitSuffix()}` : `Retro ${today()}: ${applied.length} agent instruction fixes${commitSuffix()}`;
      const url = (await run("gh", ["pr", "create", "--base", b.base, "--head", b.branch, "--title", title, "--body-file", "-"], { cwd: b.worktree, timeout: 120_000, input: body })).trim().split("\n").pop()!;
      b.prUrl = url;
      saveRun(r);
      await git(repo, ["worktree", "remove", "--force", b.worktree]).catch((cause) => bb.log.warn(`worktree remove: ${errText(cause)}`));
      return url;
    });
  }

  // --- owner actions
  function editRoots({ add, remove }: z.infer<typeof ownerInputs.roots>): string[] {
    let roots = extraRoots();
    if (add) {
      if (!path.isAbsolute(expandHome(add))) throw new Error(`folder must be absolute or start with ~/: ${add}`);
      roots = [...new Set([...roots, path.resolve(expandHome(add))])];
    }
    if (remove) roots = roots.filter((r) => r !== path.resolve(expandHome(remove)));
    setConfig("roots", roots);
    return roots;
  }

  // bb itself refuses a foreign Origin and non-JSON bodies on these routes. Requiring
  // an Origin at all keeps CLI-style callers out; it is not proof against a local
  // process that forges browser headers (bb has no such proof for plugins).
  // Newer than the pinned SDK types; tells an agent on another machine from the owner.
  const http = bb.http as typeof bb.http & { experimental_caller?: (c: unknown) => { kind: string } };
  const callerKind = http.experimental_caller && ((c: unknown) => http.experimental_caller!(c).kind);
  function ownerRoute<K extends keyof typeof ownerInputs>(name: K, action: (input: z.infer<(typeof ownerInputs)[K]>) => unknown) {
    bb.http.route("POST", `/${name}`, async (c) => {
      if (!c.req.header("origin") || (callerKind?.(c) ?? "owner") !== "owner") return c.json({ ok: false, error: text().ownerOnly }, 403);
      try {
        const input = ownerInputs[name].parse(await c.req.json()) as z.infer<(typeof ownerInputs)[K]>;
        return c.json({ ok: true, result: await action(input) });
      } catch (cause) {
        return c.json({ ok: false, error: errText(cause) }, 400);
      }
    });
  }
  ownerRoute("apply", ({ id }) => apply(id));
  ownerRoute("undo", ({ id }) => undo(id));
  ownerRoute("pr", async ({ runId, repo }) => ({ url: await openPr(runId, repo) }));
  ownerRoute("roots", editRoots);

  // --- rpc
  bb.rpc.register(rpcContract, {
    overview: async () => {
      let ps: ProjectInfo[] = [];
      try {
        ps = await projects();
      } catch (cause) {
        bb.log.warn(`projects: ${errText(cause)}`);
      }
      return { projects: ps, runs: listRuns(undefined, 30), proposals: listProposals({}, 300), roots: extraRoots() };
    },
    reject: async ({ id, reason }) => reject(id, reason),
    startRun: ({ projectId, days }) => startRun(projectId, days),
  });

  // --- cli
  const COMMANDS: [string, string, string][] = [
    ["run", "bb retro run --project <id> [--days 7] [--provider <id>] [--model <id>] [--here]", "Start a retro thread in the project (--here: run in the current thread)"],
    ["digest", "bb retro digest --project <id> [--days 7] [--thread <id>]... [--max-threads 40] [--user-chars 300] [--fix-days 7]", "Recent threads, blocking review findings and fixes after merge"],
    ["history", "bb retro history --project <id> [--json]", "Pending, applied and rejected proposals (never re-propose them)"],
    ["propose", "bb retro propose --run <id> --file <proposals.json>", "Submit proposals (JSON array) from a retro thread"],
    ["list", "bb retro list [--project <id>] [--run <id>] [--status pending|applied|rejected|failed] [--json]", "List proposals"],
    ["show", "bb retro show <proposal-id>", "Show one proposal in full"],
    ["reject", "bb retro reject <proposal-id> [--reason <text>]", "Reject and remember a proposal"],
    ["withdraw", "bb retro withdraw <proposal-id>", "Drop your own wrong pending proposal without remembering it as rejected"],
    ["runs", "bb retro runs [--project <id>]", "List retro runs"],
    ["repo", "bb retro repo <path> --base <branch>", "Per-repo base branch"],
    ["roots", "bb retro roots", "Extra directories proposals may edit (the owner changes them on the page)"],
  ];
  const usage = COMMANDS.map(([, u, s]) => `${u.padEnd(70)}  ${s}`);

  function opts(argv: string[]) {
    const pos: string[] = [];
    const named = new Map<string, string[]>();
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i]!;
      if (a.startsWith("--")) {
        const [k, inline] = a.slice(2).split("=", 2) as [string, string | undefined];
        const v = inline ?? (argv[i + 1] && !argv[i + 1]!.startsWith("--") ? argv[++i]! : "true");
        named.set(k, [...(named.get(k) ?? []), v]);
      } else pos.push(a);
    }
    const one = (k: string) => named.get(k)?.at(-1);
    const need = (k: string, hint?: string) => {
      const v = one(k);
      if (!v || v === "true") throw new Error(`missing --${k}${hint ? ` (${hint})` : ""}`);
      return v;
    };
    return { pos, one, need, all: (k: string) => named.get(k) ?? [], flag: (k: string) => named.has(k) };
  }

  function line(p: Proposal): string {
    const extra = p.status === "applied" ? ` [${p.mode}${p.commit ? ` ${p.branch}@${p.commit}` : ""}]` : p.status === "rejected" && p.reason ? ` — ${cut(p.reason, 80)}` : p.error ? ` ! ${cut(p.error, 100)}` : "";
    return `${p.id}  ${p.status.padEnd(8)} ${p.category.padEnd(12)} ${cut(p.title, 80)}  → ${p.file.replace(HOME, "~")}${extra}`;
  }
  function details(p: Proposal): string {
    return [
      line(p),
      `run ${p.runId} · op ${p.op}${p.subject ? ` · subject "${p.subject}"` : ""}`,
      `Why: ${p.rationale}`,
      `Evidence: ${p.evidence.map((e) => `${evidenceName(e)}${e.note ? ` (${e.note})` : ""}`).join("; ")}`,
      p.anchor ? `Anchor:\n${p.anchor}` : "",
      `Text:\n${p.text}`,
    ]
      .filter(Boolean)
      .join("\n");
  }

  bb.cli.register({
    name: "retro",
    summary: "Retrospectives over a project's bb threads: small instruction fixes, approved one by one",
    commands: COMMANDS.map(([name, u, summary]) => ({ name, summary, usage: u })),
    async run(argv, ctx) {
      const [command, ...rest] = argv;
      const o = opts(rest);
      const json = o.flag("json");
      const ok = (stdout: string) => ({ exitCode: 0, stdout });
      try {
        switch (command) {
          case "run": {
            const projectId = o.one("project") ?? ctx.projectId;
            if (!projectId) throw new Error("missing --project <id> (bb project list)");
            if (o.flag("here") && !ctx.threadId) throw new Error("--here works only from inside a bb thread");
            const r = await startRun(projectId, Number(o.one("days") ?? 7), { provider: o.one("provider"), model: o.one("model"), hereThreadId: o.flag("here") ? ctx.threadId : undefined });
            if (o.flag("here")) return ok(json ? JSON.stringify(r) : `Run ${r.id} for ${r.projectName}, no new thread: do the "A retro run" steps of skill retro-plugin here.\n\n${runPrompt(r, (await project(projectId)).paths)}`);
            return ok(json ? JSON.stringify(r) : `Started ${r.id}: thread ${r.threadId ?? "?"} in ${r.projectName}. Proposals appear on the Retro page and in bb retro list --run ${r.id}.`);
          }
          case "digest": {
            const projectId = o.one("project") ?? ctx.projectId;
            if (!projectId) throw new Error("missing --project <id>");
            return ok(
              await digest(projectId, Number(o.one("days") ?? 7), {
                threadIds: o.all("thread"),
                maxThreads: Math.min(80, Number(o.one("max-threads") ?? 40)),
                userChars: Math.min(1500, Number(o.one("user-chars") ?? 300)),
                fixDays: Number(o.one("fix-days") ?? 7),
              }),
            );
          }
          case "history": {
            const projectId = o.need("project");
            const ps = listProposals({ projectId });
            if (json) return ok(JSON.stringify(ps.map((p) => ({ id: p.id, status: p.status, title: p.title, file: p.file, text: p.text, reason: p.reason }))));
            return ok(ps.length ? ps.map((p) => `${line(p)}\n    text: ${cut(p.text, 200)}`).join("\n") : "No decided proposals yet.");
          }
          case "propose": {
            const runId = o.need("run");
            const file = path.resolve(ctx.cwd ?? process.cwd(), expandHome(o.need("file", "JSON array of proposals")));
            const data = JSON.parse(await readFile(file, "utf8")) as unknown;
            const res = await submit(runId, Array.isArray(data) ? data : [data]);
            if (json) return ok(JSON.stringify(res));
            return ok(
              [
                `Added ${res.added.length}:`,
                ...res.added.map(line),
                ...(res.skipped.length ? [`Skipped ${res.skipped.length}:`, ...res.skipped.map((s) => `  ${s.title}: ${s.why}`)] : []),
              ].join("\n"),
            );
          }
          case "list": {
            const ps = listProposals({ projectId: o.one("project"), runId: o.one("run"), status: o.one("status") });
            return ok(json ? JSON.stringify(ps) : ps.map(line).join("\n") || "No proposals.");
          }
          case "show":
            return ok(json ? JSON.stringify(getProposal(o.pos[0] ?? "")) : details(getProposal(o.pos[0] ?? "")));
          case "reject":
            return ok(line(reject(o.pos[0] ?? "", o.one("reason") ?? null)));
          case "withdraw": {
            const p = getProposal(o.pos[0] ?? "");
            if (p.status === "applied" || p.status === "rejected") throw new Error(`proposal is ${p.status}; only a pending one can be withdrawn`);
            db.prepare(`DELETE FROM proposals WHERE id = ?`).run(p.id);
            return ok(`Withdrew ${p.id} (not remembered as rejected).`);
          }
          case "apply":
          case "undo":
          case "pr":
            throw new Error(text().ownerOnly);
          case "runs": {
            const rs = listRuns(o.one("project"));
            if (json) return ok(JSON.stringify(rs));
            return ok(
              rs
                .map((r) => {
                  const ps = listProposals({ runId: r.id });
                  const n = (s: string) => ps.filter((p) => p.status === s).length;
                  return `${r.id}  ${new Date(r.createdAt).toISOString().slice(0, 16)}  ${r.projectName}  thread ${r.threadId ?? "-"}  pending ${n("pending")} applied ${n("applied")} rejected ${n("rejected")}${r.branches.map((b) => `  ${b.branch}${b.prUrl ? ` ${b.prUrl}` : ""}`).join("")}`;
                })
                .join("\n") || "No runs.",
            );
          }
          case "repo": {
            const repoPath = o.pos[0];
            const all = repoConfigs();
            if (!repoPath) return ok(JSON.stringify(all, null, 2));
            const top = (await git(path.resolve(expandHome(repoPath)), ["rev-parse", "--show-toplevel"])).trim();
            all[top] = repoConfigSchema.parse({ base: o.need("base") });
            setConfig("repos", all);
            return ok(`${top}: base origin/${all[top]!.base}`);
          }
          case "roots": {
            if (o.pos.length) throw new Error(text().ownerOnly);
            const roots = extraRoots();
            return ok(roots.join("\n") || "No extra roots (allowed: project checkout, ~/.bb, ~/.claude).");
          }
          default:
            return { exitCode: command && command !== "help" && command !== "--help" ? 1 : 0, stdout: `Usage:\n  ${usage.join("\n  ")}` };
        }
      } catch (cause) {
        return { exitCode: 1, stderr: `bb retro ${command}: ${errText(cause)}` };
      }
    },
  });

  bb.onDispose(() => {
    locks.clear();
  });
}
