import { describe, expect, test } from "bun:test";
import { applyEdit, digestLog, evidenceSchema, userEnv } from "./server";

describe("applyEdit", () => {
  test("append adds a trailing newline when the file lacks one", () => {
    expect(applyEdit("a", { op: "append", text: "b" })).toBe("a\nb\n");
  });
  test("insert_after puts text on the line after the anchor's line", () => {
    expect(applyEdit("x\n## Rules\ny\n", { op: "insert_after", anchor: "## Rules", text: "- new" })).toBe("x\n## Rules\n- new\ny\n");
  });
  test("insert_after at the end of a file without newline", () => {
    expect(applyEdit("x\nlast", { op: "insert_after", anchor: "last", text: "z" })).toBe("x\nlast\nz\n");
  });
  test("replace swaps the exact anchor", () => {
    expect(applyEdit("a old b", { op: "replace", anchor: "old", text: "new" })).toBe("a new b");
  });
  test("an ambiguous or missing anchor is refused", () => {
    expect(() => applyEdit("a a", { op: "replace", anchor: "a", text: "b" })).toThrow(/more than once/);
    expect(() => applyEdit("a", { op: "replace", anchor: "z", text: "b" })).toThrow(/not found/);
  });
  test("create refuses an existing file", () => {
    expect(applyEdit(null, { op: "create", text: "x" })).toBe("x\n");
    expect(() => applyEdit("", { op: "create", text: "x" })).toThrow(/exists/);
  });
});

test("digestLog keeps user turns, signals and the final answer", () => {
  const log = [
    "── User ──────────",
    "Add FE-1",
    "── Assistant ─────",
    "Working on it.",
    "Review 2: blocking: the test failed again",
    "── User ──────────",
    "[bb message from thread:thr_abc123] the report is ready",
    "── Assistant ─────",
    "Done, PR #1.",
  ].join("\n");
  const out = digestLog(log, { userChars: 100, maxUser: 10, maxSignals: 5 });
  expect(out).toEqual([
    "  • USER: Add FE-1",
    "  • msg from thr_abc123: the report is ready",
    "  ~ Review 2: blocking: the test failed again",
    "  = final: Done, PR #1.",
  ]);
});

test("digestLog labels bb system notices apart from the user", () => {
  const out = digestLog("── User ──\n[bb system] @thread:thr_x completed: ok", { userChars: 100, maxUser: 10, maxSignals: 5 });
  expect(out[0]).toBe("  • bb: @thread:thr_x completed: ok");
});

test("evidence names a thread, or the commit or PR that fixed it", () => {
  expect(evidenceSchema.safeParse({ threadId: "thr_abc" }).success).toBe(true);
  expect(evidenceSchema.safeParse({ ref: "#412", note: "fix" }).success).toBe(true);
  expect(evidenceSchema.safeParse({ ref: "9ba7cfef" }).success).toBe(true);
  expect(evidenceSchema.safeParse({ note: "no source" }).success).toBe(false);
  expect(evidenceSchema.safeParse({ ref: "see above" }).success).toBe(false);
});

test("CLI calls from the server go to this server, as the user", () => {
  const env = userEnv({ BB_SERVER_PORT: "39990", BB_THREAD_ID: "thr_1", PATH: "/bin" });
  expect(env).toEqual({ BB_SERVER_PORT: "39990", BB_SERVER_URL: "http://127.0.0.1:39990", PATH: "/bin" });
  expect(userEnv({ BB_SERVER_PORT: "1", BB_SERVER_URL: "http://host:2" }).BB_SERVER_URL).toBe("http://host:2");
  expect(userEnv({}).BB_SERVER_URL).toBeUndefined();
});
