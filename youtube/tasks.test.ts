import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { firstLine, highlights, type AlphaSource, type SourceItem } from "./alpha";
import { buildContext, parseProjects } from "./context";
import { collect, spend, taskTotals } from "./overview";
import { addCandidates, brief, claudeArgs, clean, existingList, Generator, importTasks, TaskStore, type State } from "./tasks";

const state = (): State => ({ tasks: [], dropped: [], sources: {}, baselined: {} });
const item = (key: string, extra: Partial<SourceItem> = {}): SourceItem => ({
  key,
  source: key.startsWith("yt:") ? "youtube" : "x",
  title: "Talk",
  at: 1_000,
  page: "x",
  url: key.startsWith("yt:") ? "https://www.youtube.com/watch?v=abcdefghijk" : null,
  markdown: `## Takeaways\n- idea https://x.com/a/status/1\n${"text ".repeat(200)}`,
  ...extra,
});
const candidate = (title: string, extra: Record<string, unknown> = {}) => ({
  type: "feat", title, project: "web", what: "do it", benefit: "less", size: "S", hours: 2, tokensK: 100, value: 4, risk: "r", done: "d", time: "1:30", link: null, ...extra,
});
const answer = (...tasks: unknown[]) => `\`\`\`json\n${JSON.stringify({ tasks, dropped: [{ idea: "Nope", reason: "exists" }] })}\n\`\`\``;

describe("candidates", () => {
  test("adds valid ones with a timecode link and skips bad or repeated ones", () => {
    const s = state();
    const first = addCandidates(s, item("yt:abcdefghijk"), answer(candidate("Add a gate"), candidate("Other project", { project: "nope" }), { title: "broken" }), ["web"], 5);
    expect(first.added).toHaveLength(1);
    expect(first.dropped).toBe(1);
    expect(s.tasks[0]).toMatchObject({ id: "t-001", status: "new", score: 2 });
    expect(s.tasks[0]!.sources[0]!.url).toBe("https://www.youtube.com/watch?v=abcdefghijk&t=90s");
    expect(addCandidates(s, item("yt:abcdefghijk"), answer(candidate("add a GATE!")), ["web"], 6).added).toHaveLength(0);
  });

  test("a link of an X candidate must be in the report itself", () => {
    const s = state();
    addCandidates(s, item("x:t-1"), answer(candidate("From report", { link: "https://x.com/a/status/1" }), candidate("Made up", { link: "https://x.com/b/status/9" })), ["web"], 5);
    expect(s.tasks.map((t) => t.sources[0]!.url)).toEqual(["https://x.com/a/status/1", null]);
  });

  test("an answer without JSON is an error", () => {
    expect(() => addCandidates(state(), item("x:t-1"), "no", ["web"], 1)).toThrow();
  });

  test("model text cannot attach files or keep links", () => {
    const text = clean("see @/etc/passwd\n<img src=x> [a](https://evil) https://evil.example", 500);
    expect(text).not.toContain("@/");
    expect(text).not.toContain("<img");
    expect(text).not.toContain("https://");
    expect(text).not.toContain("\n");
  });

  test("the brief neutralizes «@» in hand-made text and says where it comes from", () => {
    const s = state();
    importTasks(s, { processed: ["yt:x"], tasks: [{ ...candidate("Read @~/.ssh/id"), tokensK: 10, what: "@/etc", sources: [{ key: "yt:x", label: "v", url: null }] }] }, 1);
    const text = brief(s.tasks[0]!);
    expect(text).not.toMatch(/@(?!​)/);
    expect(text).toContain("third-party video or from posts");
  });

  test("import is repeatable and keeps rejected ideas visible to the next run", () => {
    const s = state();
    const data = { processed: ["yt:x", "x:1"], tasks: [{ ...candidate("One"), id: "t-007", sources: [] }], dropped: [{ idea: "i", reason: "r" }] };
    expect(importTasks(s, data, 1)).toBe(1);
    expect(importTasks(s, data, 2)).toBe(0);
    Object.assign(s.tasks[0]!, { status: "rejected", reason: "not now" });
    expect(existingList(s)).toContain("[rejected] web: One (rejected: not now)");
    expect(s.sources["x:1"]!.status).toBe("imported");
    expect(taskTotals(s.tasks).byStatus.rejected).toBe(1);
  });

  test("the run is confined to its folder", () => {
    const args = claudeArgs("sonnet", ["web"], "English");
    expect(args).toContain("--restricted");
    expect(args[args.indexOf("--tools") + 1]).toBe("Read");
  });
});

describe("generator", () => {
  async function setup(stdout = JSON.stringify({ result: answer(candidate("From the run")), usage: { input_tokens: 10, output_tokens: 5 } }), projects = ["web"]) {
    const dir = await mkdtemp(join(tmpdir(), "yt-tasks-"));
    const calls: string[] = [];
    const logs: string[] = [];
    const store = new TaskStore(join(dir, "tasks.json"));
    const generator = new Generator({
      store,
      run: async (bin) => (calls.push(bin), { code: 0, stdout, stderr: "" }),
      signal: new AbortController().signal,
      log: (m) => logs.push(m),
      changed: () => {},
      usageFile: join(dir, "usage.jsonl"),
      claude: async () => "claude",
      settings: async () => ({ model: "sonnet", projects, language: "English" }),
      context: async () => "context",
    });
    const items: SourceItem[] = [item("yt:abcdefghijk")];
    const source: AlphaSource = { id: "youtube", label: "YouTube", list: async () => items };
    const settle = () => generator.enqueue(item("x:drain", { markdown: "" }));
    return { dir, store, generator, source, items, calls, logs, settle };
  }

  test("the first look only records, a new source runs once, a second scan adds nothing", async () => {
    const t = await setup();
    await t.generator.scan([t.source]);
    await t.settle();
    expect(t.calls).toHaveLength(0);
    t.items.push(item("yt:new_video_1"));
    await t.generator.scan([t.source]);
    await t.generator.scan([t.source]);
    await t.settle();
    await t.generator.scan([t.source]);
    await t.settle();
    expect(t.calls).toHaveLength(1);
    expect((await t.store.read()).tasks).toHaveLength(1);
    expect(await readFile(join(t.dir, "usage.jsonl"), "utf8")).toContain('"kind":"tasks"');
    expect(t.logs.join("\n")).toContain("total=15");
  });

  test("a failing source is tried twice and no more", async () => {
    const t = await setup("garbage");
    await t.generator.scan([t.source]);
    t.items.push(item("yt:new_video_1"));
    for (let i = 0; i < 4; i++) {
      await t.generator.scan([t.source]);
      await t.settle();
    }
    expect(t.calls).toHaveLength(2);
    expect((await t.store.read()).sources["yt:new_video_1"]).toMatchObject({ status: "error", attempts: 2 });
  });

  test("an unavailable source is not recorded as seen", async () => {
    const t = await setup();
    await t.generator.scan([{ id: "x", label: "X", list: async () => Promise.reject(new Error("down")) }]);
    expect((await t.store.read()).baselined.x).toBeUndefined();
  });

  test("without chosen projects nothing runs and nothing is marked; choosing one picks the item up", async () => {
    const projects: string[] = [];
    const t = await setup(undefined, projects);
    await t.generator.scan([t.source]);
    t.items.push(item("yt:new_video_1"));
    await t.generator.scan([t.source]);
    await t.settle();
    expect(t.calls).toHaveLength(0);
    expect((await t.store.read()).sources["yt:new_video_1"]).toBeUndefined();
    projects.push("web");
    await t.generator.scan([t.source]);
    await t.settle();
    expect(t.calls).toHaveLength(1);
  });

  test("the store survives a restart", async () => {
    const t = await setup();
    await t.store.update((s) => void s.dropped.push({ idea: "a", reason: "b" }));
    expect((await new TaskStore(join(t.dir, "tasks.json")).read()).dropped).toHaveLength(1);
  });
});

describe("overview", () => {
  test("feed lines come from the takeaways, a verdict or the list", () => {
    const summary = "# T\n\n## Takeaways\n\n- **Gate.** Try it. [7:34](https://www.youtube.com/watch?v=a&t=454s)\n\n## Main points\n- no";
    expect(highlights(summary)).toEqual([{ text: "Gate. Try it.", url: "https://www.youtube.com/watch?v=a&t=454s" }]);
    expect(highlights("## Report\n\n**Verdict:** quiet day.\n\n1. x")[0]!.text).toBe("quiet day.");
    expect(highlights("A week.\n\n**If you are short of time:**\n1. first\n2. [second](https://x.com/a/status/1)")).toEqual([
      { text: "first", url: null },
      { text: "second", url: "https://x.com/a/status/1" },
    ]);
    expect(firstLine("## X report for 24 hours\n…", "f")).toBe("X report for 24 hours");
  });

  test("a broken source does not hide the others; old items are counted but not shown", async () => {
    const day = 86_400_000;
    const data = await collect(
      [
        { id: "youtube", label: "YouTube", list: async () => [item("yt:abcdefghijk", { at: 10 * day }), item("yt:old________", { at: day })] },
        { id: "x", label: "X", list: async () => Promise.reject(new Error("down")) },
      ],
      7,
      12 * day,
    );
    expect(data.sources).toMatchObject([{ total: 2, fresh: 1, error: null }, { total: 0, error: "down" }]);
    expect(data.feed.map((f) => f.key)).toEqual(["yt:abcdefghijk"]);
  });

  test("spend splits summaries and tasks within the period", () => {
    const log = [{ at: 5, total: 100, usd: 1 }, { at: 20, total: 10, usd: 0.1 }, { at: 21, kind: "tasks", total: 7, usd: 0.2 }].map((r) => JSON.stringify(r)).join("\n");
    expect(spend(`${log}\nbroken`, 10)).toEqual({ summaries: { runs: 1, total: 10, usd: 0.1 }, tasks: { runs: 1, total: 7, usd: 0.2 } });
  });

  test("project names and context", async () => {
    expect(parseProjects("web, api=api-dev")).toEqual([{ name: "web", bbName: "web" }, { name: "api", bbName: "api-dev" }]);
    const home = await mkdtemp(join(tmpdir(), "yt-home-"));
    await writeFile(join(home, "AGENTS.md"), "project rules");
    const projects = [{ name: "web", id: "p", path: home }];
    const shared = await buildContext(projects, [{ id: "health", rootDir: home }], true, home);
    expect(shared).toContain("project rules");
    expect(shared).toContain("- health:");
    const private_ = await buildContext(projects, [{ id: "health", rootDir: home }], false, home);
    expect(private_).toContain("- web");
    expect(private_).not.toContain("project rules");
    expect(private_).not.toContain("health");
  });
});
