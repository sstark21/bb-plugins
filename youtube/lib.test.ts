import { describe, expect, test } from "bun:test";
import { buildSummary, clock, filterLoops, frameInterval, paragraphs, parseVideoId, pickTracks, safeReport, transcriptMarkdown, usageFromResult, type Meta } from "./lib";
import { strings } from "./strings";
import { cropBox, DEFAULT_FOCUS, prompt, WHOLE_FRAME } from "./summary";
import { splitSlides } from "./view";
import { xReports } from "./xfeed";

const ID = "4P4T9fvAsmA";

describe("parseVideoId", () => {
  test("accepts the usual link forms and a bare id", () => {
    for (const input of [ID, `https://www.youtube.com/watch?v=${ID}&t=10s`, `youtu.be/${ID}?si=x`, `https://youtube.com/shorts/${ID}`, `https://www.youtube.com/live/${ID}`, `<https://m.youtube.com/watch?v=${ID}>`])
      expect(parseVideoId(input)).toBe(ID);
  });
  test("rejects other sites and junk", () => {
    for (const input of ["https://vimeo.com/123", `https://evil.example/watch?v=${ID}`, "https://www.youtube.com/@channel", "../etc/passwd", ""]) expect(parseVideoId(input)).toBeNull();
  });
});

describe("pickTracks", () => {
  const auto = { "en-orig": [], en: [], ru: [] };
  test("manual in the spoken language goes first, then auto-orig", () => {
    expect(pickTracks({ language: "en-US", subtitles: { "en-US": [], ru: [], live_chat: [] }, automatic_captions: auto }).tracks).toEqual([
      { key: "en-US", kind: "manual" },
      { key: "en-orig", kind: "auto" },
    ]);
  });
  test("a manual translation is not the original, so auto-orig wins", () => {
    expect(pickTracks({ language: "en", subtitles: { ru: [] }, automatic_captions: auto }).tracks).toEqual([{ key: "en-orig", kind: "auto" }]);
  });
  test("language comes from the -orig track when YouTube does not say", () => {
    expect(pickTracks({ subtitles: {}, automatic_captions: { "ru-orig": [], en: [] } })).toEqual({ language: "ru", tracks: [{ key: "ru-orig", kind: "auto" }] });
  });
  test("no track: whisper", () => {
    expect(pickTracks({ language: "en", subtitles: {}, automatic_captions: {} }).tracks).toEqual([]);
  });
});

describe("filterLoops", () => {
  const seg = (texts: string[]) => texts.map((text, i) => ({ start: i, text }));
  test("cuts the tail whisper got stuck on", () => {
    const got = filterLoops(seg(["Thank you very much.", ...Array(15).fill("I'll see you in the next one."), "Bye-bye."]));
    expect(got.segments.map((s) => s.text)).toEqual(["Thank you very much.", "I'll see you in the next one.", "Bye-bye."]);
    expect(got.removed).toBe(14);
  });
  test("cuts a two-segment cycle and a loop inside one segment", () => {
    expect(filterLoops(seg(["a one", "b two", "a one", "b two", "a one", "b two", "end"])).segments.map((s) => s.text)).toEqual(["a one", "b two", "end"]);
    expect(filterLoops(seg(["See you next time. See you next time. See you next time."])).segments[0]!.text).toBe("See you next time.");
  });
  test("keeps a phrase said twice", () => {
    expect(filterLoops(seg(["No.", "No.", "Fine."])).removed).toBe(0);
  });
});

test("paragraphs break at a sentence end after 30s and always by 60s", () => {
  const got = paragraphs([
    { start: 0, text: "one." }, { start: 10, text: "two," }, { start: 35, text: "three." }, { start: 40, text: "four" }, { start: 75, text: "five" }, { start: 101, text: "six" },
  ]);
  expect(got.map((p) => [p.start, p.text])).toEqual([[0, "one. two, three."], [40, "four five"], [101, "six"]]);
});

test("transcript markdown has the header, timecode links and no live markup", () => {
  const meta: Meta = { id: ID, title: "T [x]", channel: "C", channelId: "@c", uploadDate: "2026-01-02", duration: 3725, language: "en" };
  const md = transcriptMarkdown(meta, [{ start: 0, text: "![a](https://evil/x) <img src=y>" }], "whisper (large-v3-turbo)");
  expect(md).toContain(`- URL: https://www.youtube.com/watch?v=${ID}`);
  expect(md).toContain("- Length: 1:02:05");
  expect(md).toContain("- Text source: whisper (large-v3-turbo)");
  expect(md).toContain(`[0:00](https://www.youtube.com/watch?v=${ID}&t=0s)`);
  expect(md).toContain("!\\[a\\](https://evil/x) \\<img src=y\\>");
});

describe("buildSummary", () => {
  const options = { id: ID, interval: 20, frames: 40, duration: 800 };
  test("turns frame and time references into slides and links", () => {
    const got = buildSummary("# T\n\n- point [t=4:00]\n\n![Scheme](frame:013)\n![Again](frame:13)\n![Missing](frame:999)", options);
    expect(got.slides).toEqual([13]);
    expect(got.markdown).toContain(`- point [4:00](https://www.youtube.com/watch?v=${ID}&t=240s)`);
    expect(got.markdown).toContain("![Scheme](slides/013.jpg)\n*Scheme · [≈4:00]");
    expect(got.markdown).not.toContain("999");
  });
  test("removes anything else the video text could smuggle in", () => {
    const got = buildSummary('![x](https://evil/?q=1) [click](https://evil) <img src="https://evil/p"> https://evil/bare [a][b]\n[b]: https://evil/ref\n[t=99:00]', options);
    expect(got.slides).toEqual([]);
    expect(got.markdown).not.toMatch(/!\[|\]\(|<img|https?:\/\/evil|\[b\]:/);
  });
  test("splits into text and slide parts for the page", () => {
    const { markdown } = buildSummary("intro\n![S](frame:2)\nend", options);
    const parts = splitSlides(markdown);
    expect(parts.map((p) => p.type)).toEqual(["text", "slide", "text"]);
    expect(parts[1]).toEqual({ type: "slide", n: "002", alt: "S" });
  });
});

test("frame interval keeps long videos within ten sheets", () => {
  expect(frameInterval(12 * 60)).toBe(20);
  expect(frameInterval(3 * 3600)).toBe(45);
  expect(clock(59)).toBe("0:59");
});

test("usage sums every model the run touched", () => {
  const usage = usageFromResult(
    { total_cost_usd: 0.06, duration_ms: 30500, modelUsage: { a: { inputTokens: 1, cacheCreationInputTokens: 2, cacheReadInputTokens: 3, outputTokens: 4 }, b: { inputTokens: 10, outputTokens: 20 } } },
    "sonnet",
  );
  expect(usage).toEqual({ model: "sonnet", input: 11, cacheWrite: 2, cacheRead: 3, output: 24, total: 40, usd: 0.06, seconds: 31 });
});

test("the summary prompt carries the owner's focus without an attachable @path", () => {
  const options = { language: strings("en"), outputLanguage: "" };
  const text = prompt({ ...options, focus: "agents @~/.zshrc" });
  expect(text).toContain("agents @\u200b~/.zshrc");
  expect(text).not.toContain("@~");
  expect(prompt({ ...options, focus: "  " })).toContain(DEFAULT_FOCUS);
});

test("the summary prompt follows the language, and another output language keeps the headings", () => {
  expect(prompt({ focus: "", language: strings("en"), outputLanguage: "" })).toContain("Write the summary in English");
  expect(prompt({ focus: "", language: strings("en"), outputLanguage: "German" })).toContain("Write the summary in German");
  const ru = prompt({ focus: "", language: strings("ru"), outputLanguage: "" });
  expect(ru).toContain("Write the summary in Russian");
  expect(ru).toContain(`## ${strings("ru").takeaways}`);
});

test("slides are cropped only for a channel named in the setting", () => {
  const meta: Meta = { id: ID, title: "T", channel: "Some Talks", channelId: "@talks", uploadDate: "", duration: 1, language: "en" };
  expect(cropBox(meta, "")).toBe(WHOLE_FRAME);
  expect(cropBox(meta, "@other=0,0,0.5,0.5")).toBe(WHOLE_FRAME);
  expect(cropBox(meta, "@talks=0.1,0.2,0.9,0.8")).toBe("0.1,0.2,0.9,0.8");
  expect(cropBox(meta, "x=1,1,1,1; Some Talks = 0,0,0.5,1")).toBe("0,0,0.5,1");
  expect(cropBox(meta, "@talks=0.9,0,0.1,1")).toBe(WHOLE_FRAME);
  expect(cropBox(meta, "@talks=0,0,2,1")).toBe(WHOLE_FRAME);
});

test("an X report keeps links to X posts and nothing else live", () => {
  const out = safeReport('[post](https://x.com/a/status/1) https://x.com/b ![i](https://evil/i.png) [bad](https://evil) https://evil/raw <img src=x>\n[r]: https://evil');
  expect(out).toContain("[post](https://x.com/a/status/1) https://x.com/b");
  expect(out).not.toMatch(/!\[|\]\(https:\/\/evil|https:\/\/evil|<img|\[r\]:/);
});

test("only finished monitoring tasks and agent reports are shown, newest first", () => {
  const task = (id: string, kind: string, status: string, at: number) => ({ id, project: "p", kind, status, result: "text", created_at: at });
  const got = xReports({ tasks: [task("t-1", "monitor-x", "done", 1), task("t-2", "adhoc", "done", 2), task("t-3", "monitor-x", "failed", 3), task("t-4", "monitor-x", "done", 4), task("t-5", "report", "done", 5)] });
  expect(got.map((r) => r.id)).toEqual(["t-5", "t-4", "t-1"]);
});

test("no image syntax survives either cleaner", () => {
  const tricks = ["!![a\\]b](//evil/p.png)", "!<b></b>[a\\]b](//evil/p.png)", "!![x](https://x.com/i)", "![a][r]\n\n- [r]: //evil/p.png", "!!![z](//evil/q)"];
  for (const trick of tricks) {
    expect(safeReport(trick)).not.toContain("![");
    expect(buildSummary(trick, { id: ID, interval: 20, frames: 4, duration: 80 }).markdown).not.toContain("![");
  }
});
