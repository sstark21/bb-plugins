// The whole server on the SDK's fake host: what only the owner may do, and
// where a taken task goes. No network, no model.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "./server";

const task = { type: "feat", title: "Add a gate", project: "web", sources: [], what: "w", benefit: "b", size: "S", hours: 1, tokensK: 10, value: 4, risk: "r", done: "d" };
const ORIGIN = { origin: "http://127.0.0.1:38886", "content-type": "application/json" };
let dir: string | null = null;
let stop: (() => Promise<void>) | null = null;

afterEach(async () => {
  await stop?.();
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function setup(settings: Record<string, string | boolean> = {}, spawn?: () => Promise<{ id: string }>) {
  dir = await mkdtemp(join(tmpdir(), "yt-server-"));
  const calls: { kind: string; args: any }[] = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "youtube",
    dataDir: dir,
    settings: { taskProjects: "web", ...settings },
    sdk: {
      plugins: { list: async () => ({ plugins: [] }) },
      projects: { list: async () => [{ id: "proj_web", name: "web", sources: [] }, { id: "proj_api", name: "api-dev", sources: [] }] },
      threads: {
        list: async () => [{ id: "thr_tasks", title: "Tasks" }],
        send: async (args: unknown) => (calls.push({ kind: "send", args }), {}),
        spawn: async (args: unknown) => (calls.push({ kind: "spawn", args }), spawn ? spawn() : { id: "thr_new" }),
      },
    } as never,
  });
  await plugin(bb);
  stop = () => harness.lifecycle.dispose();
  const file = join(dir, "list.json");
  await writeFile(file, JSON.stringify({ processed: [], tasks: [task] }));
  await harness.behavior.runCli(["tasks-import", file]);
  const post = async (name: string, body: unknown, headers: Record<string, string> = ORIGIN, caller?: "agent") => {
    const res = await harness.behavior.fetchHttp("POST", `/${name}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      ...(caller ? { experimental_caller: { kind: "agent" } as never } : {}),
    });
    return { status: res.status, body: (await res.json()) as { ok: boolean; error?: string } };
  };
  const state = async () => ((await harness.behavior.callRpc("tasks", null)) as { tasks: { status: string; threadId: string | null }[] }).tasks[0]!;
  return { harness, calls, post, state };
}

describe("owner actions", () => {
  test("a request without the browser's Origin, or from an agent, is refused", async () => {
    const t = await setup();
    for (const name of ["take", "reject", "restore", "projects"]) {
      expect((await t.post(name, { id: "t-001", reason: "no", projects: [], shareRules: true }, { "content-type": "application/json" })).status).toBe(403);
    }
    expect((await t.post("take", { id: "t-001" }, ORIGIN, "agent")).status).toBe(403);
    expect((await t.state()).status).toBe("new");
    expect(t.calls).toEqual([]);
  });

  test("the CLI and rpc cannot take or reject", async () => {
    const t = await setup();
    for (const command of ["tasks-take", "tasks-reject"]) expect((await t.harness.behavior.runCli([command, "t-001"])).exitCode).not.toBe(0);
    await expect(t.harness.behavior.callRpc("take", { id: "t-001" })).rejects.toThrow();
    expect((await t.state()).status).toBe("new");
  });

  test("taking starts a new thread in the task's project, once", async () => {
    const t = await setup();
    expect((await t.post("take", { id: "t-001" })).body).toEqual({ ok: true });
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]!.args).toMatchObject({ projectId: "proj_web", title: "feat: Add a gate", environment: { type: "project-default" } });
    expect(await t.state()).toMatchObject({ status: "taken", threadId: "thr_new" });
    expect((await t.post("take", { id: "t-001" })).status).toBe(400);
    expect(t.calls).toHaveLength(1);
  });

  test("with a thread title the brief goes to that thread", async () => {
    const t = await setup({ tasksThread: "Tasks" });
    await t.post("take", { id: "t-001" });
    expect(t.calls[0]).toMatchObject({ kind: "send", args: { threadId: "thr_tasks" } });
    expect(await t.state()).toMatchObject({ status: "taken", threadId: "thr_tasks" });
  });

  test("a missing task thread and a failed start both leave the task new", async () => {
    const missing = await setup({ tasksThread: "Nope" });
    expect((await missing.post("take", { id: "t-001" })).body.error).toContain('no thread titled "Nope"');
    expect((await missing.state()).status).toBe("new");
    await stop!();
    const failing = await setup({}, () => Promise.reject(new Error("no provider")));
    expect((await failing.post("take", { id: "t-001" })).body.error).toContain("no provider");
    expect(await failing.state()).toMatchObject({ status: "new", threadId: null });
  });

  test("choosing projects keeps the labels already given", async () => {
    const t = await setup({ taskProjects: "api=api-dev" });
    expect((await t.post("projects", { projects: ["api-dev", "web", "a,b"], shareRules: true })).body).toEqual({ ok: true });
    const config = (await t.harness.behavior.callRpc("config", null)) as { projects: { name: string; selected: boolean }[]; shareRules: boolean; hub: boolean };
    expect(config).toMatchObject({ shareRules: true, hub: false });
    expect(config.projects.filter((p) => p.selected).map((p) => p.name)).toEqual(["web", "api-dev"]);
    expect((await t.harness.behavior.runCli(["tasks"])).stdout).not.toContain("No task projects");
  });
});
