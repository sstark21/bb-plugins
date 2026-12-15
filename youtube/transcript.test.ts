// The stage-1 pipeline with fake programs: no network, no whisper.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Jobs } from "./jobs";
import { Store } from "./store";
import type { RunResult } from "./tools";
import { makeTranscript, type Deps } from "./transcript";

const ID = "4P4T9fvAsmA";
const JSON3 = JSON.stringify({ events: [{ tStartMs: 0, segs: [{ utf8: "hello " }, { utf8: "world" }] }, { tStartMs: 500, segs: [{ utf8: "\n" }] }] });
const WHISPER = JSON.stringify({ transcription: [{ offsets: { from: 0 }, text: " spoken words." }] });

let root: string;
let calls: string[];
let blockedUntil: number;

type Fake = { manual?: boolean; auto?: boolean; subtitleError?: string };

function deps(fake: Fake): Deps {
  const ok: RunResult = { code: 0, stdout: "", stderr: "" };
  return {
    store: new Store(join(root, "videos")),
    log: () => {},
    stage: () => {},
    subtitlesBlockedUntil: async () => blockedUntil,
    blockSubtitles: async (until) => void (blockedUntil = until),
    tools: async () => ({ ytdlp: "yt-dlp", deno: null, ffmpeg: "ffmpeg" }),
    speech: async () => ({ whisper: "whisper-cli", model: "/models/ggml-large-v3-turbo.bin" }),
    async run(bin, args, options) {
      const cwd = options?.cwd ?? root;
      if (bin === "ffmpeg") return (await writeFile(args.at(-1)!, "wav"), ok);
      if (bin === "whisper-cli") return (await writeFile(`${args[args.indexOf("-of") + 1]}.json`, WHISPER), ok);
      if (args.includes("--dump-single-json")) {
        calls.push("metadata");
        const info = {
          id: ID, title: "Talk", channel: "AI Engineer", uploader_id: "@aidotengineer", upload_date: "20261201", duration: 720, language: "en",
          subtitles: fake.manual ? { en: [] } : {},
          automatic_captions: fake.auto ? { "en-orig": [] } : {},
        };
        return { ...ok, stdout: JSON.stringify(info) };
      }
      if (args.includes("--skip-download")) {
        const lang = args[args.indexOf("--sub-langs") + 1]!;
        calls.push(`subtitles ${lang}`);
        if (fake.subtitleError) return { code: 1, stdout: "", stderr: fake.subtitleError };
        return (await writeFile(join(cwd, `sub.${lang}.json3`), JSON3), ok);
      }
      calls.push("audio");
      return (await writeFile(join(cwd, "audio.webm"), "audio"), ok);
    },
  };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "youtube-test-"));
  calls = [];
  blockedUntil = 0;
});
afterEach(() => rm(root, { recursive: true, force: true }));

const work = () => mkdtemp(join(root, "work-"));

describe("makeTranscript", () => {
  test("manual subtitles win over automatic ones", async () => {
    const { record } = await makeTranscript(deps({ manual: true, auto: true }), ID, await work());
    expect(record.transcript.source).toBe("manual");
    expect(calls).toEqual(["metadata", "subtitles en"]);
  });

  test("automatic subtitles in the spoken language", async () => {
    const d = deps({ auto: true });
    const { record } = await makeTranscript(d, ID, await work());
    expect(record.transcript.label).toBe("automatic subtitles (en-orig)");
    const md = await d.store.text(ID, "transcript.md");
    expect(md).toContain("- Channel: AI Engineer");
    expect(md).toContain("- Date: 2026-12-01");
    expect(md).toContain("hello world");
  });

  test("the second run reads the cache and runs nothing", async () => {
    const d = deps({ auto: true });
    await makeTranscript(d, ID, await work());
    calls = [];
    const second = await makeTranscript({ ...d, run: () => Promise.reject(new Error("must not run")), tools: () => Promise.reject(new Error("must not run")) }, ID, await work());
    expect(second.cached).toBe(true);
    expect(calls).toEqual([]);
  });

  test("429 goes to whisper, removes the audio and leaves subtitles alone for a while", async () => {
    const dir = await work();
    const { record } = await makeTranscript(deps({ manual: true, auto: true, subtitleError: "ERROR: HTTP Error 429: Too Many Requests" }), ID, dir);
    expect(record.transcript.label).toBe("whisper (large-v3-turbo)");
    expect(calls).toEqual(["metadata", "subtitles en", "audio"]);
    expect(blockedUntil).toBeGreaterThan(Date.now());
    expect((await readdir(dir)).filter((f) => /audio|wav/.test(f))).toEqual([]);
    calls = [];
    await makeTranscript(deps({ auto: true }), ID, await work(), { force: true });
    expect(calls).toEqual(["metadata", "audio"]);
  });

  test("subtitles need no whisper at all", async () => {
    const d = { ...deps({ auto: true }), speech: () => Promise.reject(new Error("must not run")) };
    const { record } = await makeTranscript(d, ID, await work());
    expect(record.transcript.source).toBe("auto");
  });

  test("no subtitles goes to whisper", async () => {
    const { record } = await makeTranscript(deps({}), ID, await work());
    expect(record.transcript.source).toBe("whisper");
    expect(calls).toEqual(["metadata", "audio"]);
  });

  test("--source subs never downloads audio", async () => {
    await expect(makeTranscript(deps({}), ID, await work(), { source: "subs" })).rejects.toThrow("Subtitles are unavailable");
    expect(calls).toEqual(["metadata"]);
  });
});

describe("Jobs", () => {
  test("one job at a time; a repeated request joins the queued one", async () => {
    const jobs = new Jobs(() => {});
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    jobs.add("a", "transcript", async () => (await gate, void order.push("a")));
    const b = jobs.add("b", "summary", async () => void order.push("b"));
    expect(jobs.add("b", "summary", async () => void order.push("b again"))).toBe(b);
    expect((await jobs.wait("b", 20))?.state).toBe("queued");
    release();
    await jobs.wait("b", 1000);
    expect(order).toEqual(["a", "b"]);
  });

  test("a summary request replaces a queued transcript, and errors are kept", async () => {
    const jobs = new Jobs(() => {});
    const order: string[] = [];
    jobs.add("a", "transcript", async () => void order.push("first"));
    jobs.add("c", "transcript", async () => void order.push("transcript c"));
    jobs.add("c", "summary", async () => {
      throw new Error("boom");
    });
    const job = await jobs.wait("c", 1000);
    expect(job).toMatchObject({ kind: "summary", state: "error", error: "boom" });
    expect(order).toEqual(["first"]);
  });
});
