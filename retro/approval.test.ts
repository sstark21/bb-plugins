// Only the owner applies and no command runs: an agent's two ways in (CLI, rpc)
// and the page's HTTP routes, against the real plugin in a throwaway HOME.
import { Database } from "bun:sqlite";
import { beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { localRefs } from "./local-refs";
import { runsCode } from "./risk";
import { prBody } from "./server";

const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "retro-test-")));
const repo = path.join(root, "repo");
const notes = path.join(root, "notes");
const marker = path.join(root, "ran");
const gitEnv = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const g = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, stdio: "pipe", env: { ...process.env, ...gitEnv } }).toString();

const agent = { threadId: "thr_agent", cwd: root };
const PAGE = { origin: "http://127.0.0.1:38886" };
let cli: { run(argv: string[], ctx: object): Promise<{ exitCode: number; stdout?: string; stderr?: string }> };
let rpc: Record<string, (input: unknown) => Promise<unknown>>;
const routes = new Map<string, (c: unknown) => Promise<{ status: number; body: any }>>();
let callerKind = "owner";
const spawns: any[] = [];
const values = { language: "en", runNotes: "", rulePattern: "", commitSuffix: "", prBody: "" };
let changed: (next: typeof values) => void;
const set = (next: Partial<typeof values>) => changed(Object.assign(values, next));

/** What the page sends; `headers` lets a test drop the browser's Origin. */
function post(name: string, input: unknown, headers: Record<string, string> = PAGE) {
  return routes.get(`POST /${name}`)!({
    req: { header: (h: string) => headers[h.toLowerCase()], json: async () => input },
    json: (body: unknown, status = 200) => ({ status, body }),
  });
}
const bbRetro = (...argv: string[]) => cli.run(argv, agent);

async function propose(file: string, text: string): Promise<{ id?: string; why?: string; file?: string }> {
  const f = path.join(root, "proposals.json");
  writeFileSync(f, JSON.stringify([{ title: "test edit", category: "instructions", rationale: "seen in two threads", evidence: [{ threadId: "thr_x" }], file, op: "append", text }]));
  const res = JSON.parse((await bbRetro("propose", "--run", "run_t", "--file", f, "--json")).stdout!);
  return res.added[0] ?? { why: res.skipped[0].why };
}

beforeAll(async () => {
  const origin = path.join(root, "origin.git");
  mkdirSync(repo);
  mkdirSync(notes);
  g(root, "init", "-q", "--bare", "-b", "main", origin);
  g(root, "init", "-q", "-b", "main", repo);
  writeFileSync(path.join(repo, "README.md"), "# test\n");
  g(repo, "add", ".");
  g(repo, "commit", "-qm", "init");
  g(repo, "remote", "add", "origin", origin);
  g(repo, "push", "-q", "origin", "main");
  writeFileSync(path.join(repo, ".git", "info", "exclude"), "AGENTS.md\n");
  writeFileSync(path.join(notes, "rules.md"), "rules\n");

  // The test project's checkouts are `notes` (the default) and `repo`.
  const projectRow = { id: "proj_t", name: "test", sources: [{ path: notes, hostId: "host_t", isDefault: true }, { path: repo, hostId: "host_t", isDefault: false }] };
  Object.assign(process.env, gitEnv);

  const db = new Database(path.join(root, "data.db"));
  const bb = {
    settings: { define: () => ({ get: async () => values, onChange: (f: typeof changed) => (changed = f) }) },
    sdk: {
      projects: { get: async () => projectRow, list: async () => [projectRow] },
      threads: { spawn: async (args: unknown) => (spawns.push(args), { id: "thr_retro" }), list: async () => [] },
    },
    storage: { database: () => ({ name: path.join(root, "data.db"), prepare: (s: string) => db.prepare(s) }), migrate: (_: unknown, m: string[]) => m.forEach((s) => db.run(s)) },
    rpc: { register: (_: unknown, h: typeof rpc) => (rpc = h) },
    cli: { register: (c: typeof cli) => (cli = c) },
    http: {
      route: (m: string, p: string, h: (c: unknown) => Promise<{ status: number; body: any }>) => routes.set(`${m} ${p}`, h),
      experimental_caller: () => ({ kind: callerKind }),
    },
    log: { warn() {}, info() {} },
    onDispose() {},
  };
  await (await import("./server")).default(bb as never);
  db.run(`INSERT INTO runs VALUES ('run_t','proj_t',0,?)`, [JSON.stringify({ id: "run_t", projectId: "proj_t", projectName: "test", threadId: null, createdAt: 0, days: 7, branches: [] })]);
});

describe("an agent cannot apply", () => {
  const rules = path.join(notes, "rules.md");
  test("CLI apply, undo and pr are refused and nothing is written", async () => {
    const p = await propose(rules, "from the agent");
    for (const argv of [["apply", p.id!], ["undo", p.id!], ["pr", "--run", "run_t"]]) {
      const res = await bbRetro(...argv);
      expect(res.exitCode).toBe(1);
      expect(res.stderr).toContain("only the owner");
    }
    expect(readFileSync(rules, "utf8")).toBe("rules\n");
  });
  test("there is no rpc method that edits or pushes", () => {
    expect(Object.keys(rpc).sort()).toEqual(["overview", "reject", "startRun"]);
  });
  test("the routes refuse a request without a browser Origin or from another machine", async () => {
    const p = await propose(rules, "forged");
    expect((await post("apply", { id: p.id }, {})).status).toBe(403);
    callerKind = "machine";
    expect((await post("apply", { id: p.id })).status).toBe(403);
    callerKind = "owner";
    expect(readFileSync(rules, "utf8")).toBe("rules\n");
  });
  test("allowed roots grow only from the page", async () => {
    expect((await bbRetro("roots", "add", root)).exitCode).toBe(1);
    expect((await bbRetro("roots")).stdout).not.toContain(root);
    expect((await post("roots", { add: root })).body.result).toEqual([root]);
    await post("roots", { remove: root });
  });
  test("a rejected proposal cannot be withdrawn and offered again", async () => {
    const p = await propose(rules, "rejected one");
    await bbRetro("reject", p.id!);
    expect((await bbRetro("withdraw", p.id!)).exitCode).toBe(1);
    expect((await propose(rules, "rejected one")).why).toContain("already rejected");
  });
});

test("the owner's Apply writes and Undo restores", async () => {
  const rules = path.join(notes, "rules.md");
  const p = await propose(rules, "owner approved");
  expect((await post("apply", { id: p.id })).body.result.status).toBe("applied");
  expect(readFileSync(rules, "utf8")).toContain("owner approved");
  expect((await post("undo", { id: p.id })).body.result.status).toBe("pending");
  expect(readFileSync(rules, "utf8")).toBe("rules\n");
});

describe("no command runs", () => {
  test("option-like base branches are refused", async () => {
    expect((await bbRetro("repo", repo, "--base", "--upload-pack")).exitCode).toBe(1);
    expect((await bbRetro("repo", repo, "--base", "main")).exitCode).toBe(0);
  });
  test("apply ignores a stored check and does not run git hooks", async () => {
    const hook = path.join(repo, ".git", "hooks", "pre-commit");
    writeFileSync(hook, `#!/bin/sh\ntouch ${marker}\n`);
    chmodSync(hook, 0o755);
    const db = new Database(path.join(root, "data.db"));
    db.run(`UPDATE config SET data = ? WHERE key = 'repos'`, [JSON.stringify({ [repo]: { base: "main", check: `touch ${marker}` } })]);
    const p = await propose(path.join(repo, "README.md"), "a new line");
    expect((await post("apply", { id: p.id })).body.result.mode).toBe("branch");
    expect(existsSync(marker)).toBe(false);
  });
  test("the built-in check refuses a reference to a local-only file", async () => {
    const p = await propose(path.join(repo, "README.md"), "see AGENTS.md for details");
    expect((await post("apply", { id: p.id })).body.error).toContain("local-only file");
  });
});

describe("the card names the file that gets written", () => {
  test("a symlink is proposed as its target", async () => {
    symlinkSync(path.join(notes, "rules.md"), path.join(notes, "link.md"));
    expect((await propose(path.join(notes, "link.md"), "via link")).file).toBe(path.join(notes, "rules.md"));
  });
  test("a symlink out of the allowed roots is refused", async () => {
    writeFileSync(path.join(root, "outside.sh"), "");
    symlinkSync(path.join(root, "outside.sh"), path.join(notes, "innocent.md"));
    expect((await propose(path.join(notes, "innocent.md"), "x")).why).toContain("outside the allowed roots");
  });
  test("a symlink swapped in after review is not followed", async () => {
    const p = await propose(path.join(notes, "later.md"), "y");
    expect(p.why).toContain("does not exist");
    writeFileSync(path.join(notes, "later.md"), "z\n");
    const q = await propose(path.join(notes, "later.md"), "y");
    execFileSync("ln", ["-sf", path.join(root, "outside.sh"), path.join(notes, "later.md")]);
    expect((await post("apply", { id: q.id })).status).toBe(400);
    expect(readFileSync(path.join(root, "outside.sh"), "utf8")).toBe("");
  });
});

test("localRefs reports only added lines that name an excluded path", () => {
  const diff = ["diff --git a/docs/a.md b/docs/a.md", "--- a/docs/a.md", "+++ b/docs/a.md", "@@ -1 +2 @@", "-old .clinerules/x", "+see .clinerules/x and MYAGENTS.md", "diff --git a/.gitignore b/.gitignore", "+++ b/.gitignore", "@@ -0,0 +1 @@", "+AGENTS.md"].join("\n");
  expect(localRefs("# c\nAGENTS.md\n.clinerules/\n*.log\n", diff)).toEqual(["docs/a.md:2: see .clinerules/x and MYAGENTS.md"]);
});

describe("settings", () => {
  test("a run spawns a thread in the default checkout, with the notes appended", async () => {
    set({ runNotes: "Also read TEAM.md." });
    const res = await bbRetro("run", "--project", "proj_t", "--days", "3");
    expect(res.exitCode).toBe(0);
    expect(spawns.at(-1)).toMatchObject({
      projectId: "proj_t",
      environment: { type: "host", hostId: "host_t", workspace: { type: "unmanaged", path: notes } },
    });
    expect(spawns.at(-1).title).toStartWith("Retro: test ");
    expect(spawns.at(-1).prompt).toContain("window: the last 3 days");
    expect(spawns.at(-1).prompt).toEndWith("Also read TEAM.md.");
    set({ runNotes: "" });
  });

  test("the language changes the next run without a reload", async () => {
    set({ language: "ru" });
    await bbRetro("run", "--project", "proj_t");
    expect(spawns.at(-1).title).not.toStartWith("Retro: ");
    expect((await bbRetro("apply", "rp_x")).stderr).toContain("only the owner does this");
    set({ language: "en" });
  });

  test("the commit subject takes the suffix with today's date", async () => {
    set({ commitSuffix: "(team {date})" });
    const p = await propose(path.join(repo, "README.md"), "a line with a suffix");
    const applied = (await post("apply", { id: p.id })).body.result;
    const branch = applied.branch as string;
    expect(g(repo, "log", "-1", "--format=%s", branch).trim()).toMatch(/\(team \d{4}-\d{2}-\d{2}\)$/);
    set({ commitSuffix: "" });
  });
});

describe("PR text", () => {
  const values = { run: "run_1", date: "2026-01-02", days: 7, items: "- one" };
  test("the built-in body carries the edits", () => {
    expect(prBody("", values)).toContain("- one");
    expect(prBody("", values)).toContain("A retro over 7 days");
  });
  test("a template fills its placeholders, and gets the edits even without {items}", () => {
    expect(prBody("## {days} days, {run}\n{items}", values)).toBe("## 7 days, run_1\n- one");
    expect(prBody("## Mine", values)).toBe("## Mine\n\n- one");
  });
});

test("files that can run code are marked for a warning", () => {
  for (const f of ["/r/.husky/pre-commit", "/h/.claude/settings.json", "/h/.claude/hooks/x", "/r/scripts/check.sh", "/r/package.json", "/r/.github/workflows/ci.yml"]) expect(runsCode(f)).toBe(true);
  for (const f of ["/r/AGENTS.md", "/r/docs/dev.md", "/h/.bb/skills/x/SKILL.md", "/r/.clinerules/10.md"]) expect(runsCode(f)).toBe(false);
});
