// Pure helpers: URL parsing, subtitle track choice, transcript cleanup and markdown.
import { t } from "./strings";

export type Segment = { start: number; text: string };

export type Source = "manual" | "auto" | "whisper";

export type Meta = {
  id: string;
  title: string;
  channel: string;
  channelId: string;
  uploadDate: string;
  duration: number;
  /** ISO 639 code of the spoken language, "" when YouTube does not say. */
  language: string;
};

export type Track = { key: string; kind: "manual" | "auto" };

const ID = /^[A-Za-z0-9_-]{11}$/;
const HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com"]);

export function parseVideoId(input: string): string | null {
  const text = input.trim().replace(/^<|>$/g, "");
  if (ID.test(text)) return text;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split("/").filter(Boolean);
  let id: string | null | undefined = null;
  if (host === "youtu.be") id = parts[0];
  else if (HOSTS.has(host)) {
    if (parts[0] === "watch") id = url.searchParams.get("v");
    else if (["shorts", "live", "embed", "v"].includes(parts[0] ?? "")) id = parts[1];
  }
  return id && ID.test(id) ? id : null;
}

export const watchUrl = (id: string, seconds?: number): string =>
  `https://www.youtube.com/watch?v=${id}${seconds === undefined ? "" : `&t=${Math.floor(seconds)}s`}`;

export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const pad = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  return h ? `${h}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

export function parseClock(text: string): number {
  return text.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
}

type Info = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : "");
const rec = (v: unknown): Info => (v && typeof v === "object" ? (v as Info) : {});

export function metaFromInfo(info: Info): Meta {
  const date = str(info.upload_date);
  return {
    id: str(info.id),
    title: str(info.title),
    channel: str(info.channel) || str(info.uploader),
    channelId: str(info.uploader_id) || str(info.channel_id),
    uploadDate: /^\d{8}$/.test(date) ? `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}` : "",
    duration: typeof info.duration === "number" ? info.duration : 0,
    language: str(info.language).split("-")[0]!.toLowerCase(),
  };
}

/**
 * The one subtitle track to download: manual in the spoken language, else the
 * automatic track of that language. Machine translations are never taken.
 */
export function pickTracks(info: Info): { language: string; tracks: Track[] } {
  const manual = Object.keys(rec(info.subtitles)).filter((k) => k !== "live_chat");
  const auto = Object.keys(rec(info.automatic_captions));
  const orig = auto.find((k) => k.endsWith("-orig"));
  const language = str(info.language).split("-")[0]!.toLowerCase() || (orig?.split("-")[0] ?? "");
  const inLanguage = (k: string) => k.split("-")[0]!.toLowerCase() === language;
  const tracks: Track[] = [];
  // With an unknown language a single manual track is the only safe guess.
  const own = language ? manual.find((k) => k === language) ?? manual.find(inLanguage) : manual.length === 1 ? manual[0] : undefined;
  if (own) tracks.push({ key: own, kind: "manual" });
  const autoKey = auto.find((k) => k.endsWith("-orig") && (!language || inLanguage(k)));
  if (autoKey) tracks.push({ key: autoKey, kind: "auto" });
  return { language: language || (own?.split("-")[0] ?? ""), tracks };
}

const squash = (t: string) => t.replace(/\s+/g, " ").trim();

export function parseJson3(json: string): Segment[] {
  const data = JSON.parse(json) as { events?: { tStartMs?: number; segs?: { utf8?: string }[] }[] };
  const out: Segment[] = [];
  for (const event of data.events ?? []) {
    const text = squash((event.segs ?? []).map((s) => s.utf8 ?? "").join(""));
    if (text) out.push({ start: (event.tStartMs ?? 0) / 1000, text });
  }
  return out;
}

export function parseWhisperJson(json: string): Segment[] {
  const data = JSON.parse(json) as { transcription?: { offsets?: { from?: number }; text?: string }[] };
  return (data.transcription ?? [])
    .map((s) => ({ start: (s.offsets?.from ?? 0) / 1000, text: squash(s.text ?? "") }))
    .filter((s) => s.text);
}

const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const LOOP_REPEATS = 3;

/** Cuts a phrase that repeats back to back inside one segment down to one copy. */
function collapseInside(text: string): string {
  return text.replace(/(\b[^.!?]{3,120}?[.!?])(?:\s*\1){2,}/giu, "$1");
}

/**
 * whisper.cpp can get stuck and print one phrase (or a short cycle of phrases)
 * over and over, mostly at the end. A block of 1–3 segments that occurs three
 * or more times in a row is kept once.
 */
export function filterLoops(segments: Segment[]): { segments: Segment[]; removed: number } {
  const keys = segments.map((s) => norm(s.text));
  const out: Segment[] = [];
  let removed = 0;
  for (let i = 0; i < segments.length; ) {
    let skipped = false;
    for (let period = 1; period <= 3 && !skipped; period++) {
      let repeats = 1;
      const same = (at: number) => at + period <= keys.length && keys.slice(at, at + period).every((k, j) => k === keys[i + j]);
      while (same(i + repeats * period)) repeats++;
      if (repeats >= LOOP_REPEATS) {
        out.push(...segments.slice(i, i + period));
        removed += (repeats - 1) * period;
        i += repeats * period;
        skipped = true;
      }
    }
    if (!skipped) out.push(segments[i++]!);
  }
  return { segments: out.map((s) => ({ ...s, text: collapseInside(s.text) })), removed };
}

/** Groups segments into paragraphs of roughly 30–75 seconds, preferring sentence ends. */
export function paragraphs(segments: Segment[], soft = 30, hard = 60): Segment[] {
  const out: Segment[] = [];
  let current: Segment | null = null;
  for (const segment of segments) {
    if (current) {
      const age = segment.start - current.start;
      if (age >= hard || (age >= soft && /[.!?…]["»)]?$/.test(current.text))) {
        out.push(current);
        current = null;
      }
    }
    if (current) current.text += ` ${segment.text}`;
    else current = { ...segment };
  }
  if (current) out.push(current);
  return out;
}

/** Third-party text shown as markdown must not turn into links, images or HTML. */
export const escapeMarkdown = (text: string): string => text.replace(/[\\`*_[\]<>#|]/g, "\\$&");

export function sourceLabel(source: Source, track: string): string {
  if (source === "manual") return t.manualSubs(track);
  if (source === "auto") return t.autoSubs(track);
  return `whisper (${track})`;
}

export function transcriptMarkdown(meta: Meta, segments: Segment[], source: string): string {
  const head = [
    `# ${escapeMarkdown(meta.title)}`,
    "",
    `- URL: ${watchUrl(meta.id)}`,
    `- ${t.channel}: ${escapeMarkdown(meta.channel)}`,
    `- ${t.date}: ${meta.uploadDate || t.unknown}`,
    `- ${t.length}: ${clock(meta.duration)}`,
    `- ${t.textSource}: ${source}`,
    "",
  ];
  const body = paragraphs(segments).map((p) => `[${clock(p.start)}](${watchUrl(meta.id, p.start)}) ${escapeMarkdown(p.text)}`);
  return `${head.join("\n")}\n${body.join("\n\n")}\n`;
}

/** The plain form the summary agent reads: "[m:ss] text". */
export function transcriptPlain(segments: Segment[]): string {
  return `${paragraphs(segments).map((p) => `[${clock(p.start)}] ${p.text}`).join("\n\n")}\n`;
}

/** Seconds between frames: 20, stretched so a long video stays within ten sheets. */
export const frameInterval = (duration: number): number => Math.max(20, Math.ceil(duration / 240));

/**
 * Turns the agent's answer into the stored summary. The answer is derived from
 * third-party video text, so the only images kept are `frame:N` references to
 * existing frames and the only links are the timecodes built here.
 */
export function buildSummary(answer: string, options: { id: string; interval: number; frames: number; duration: number }): { markdown: string; slides: number[] } {
  const slides: number[] = [];
  const at = (seconds: number) => `[${clock(seconds)}](${watchUrl(options.id, seconds)})`;
  const kept: string[] = [];
  const hold = (s: string) => `\u0000${kept.push(s) - 1}\u0000`;
  let text = answer.replace(/\u0000/g, "").trim();
  text = text.replace(/!\[([^\]\n]*)\]\(\s*frame:\s*0*(\d+)\s*\)/g, (_, caption: string, raw: string) => {
    const n = Number(raw);
    if (n < 1 || n > options.frames || slides.includes(n)) return "";
    slides.push(n);
    const seconds = (n - 1) * options.interval;
    const label = caption.replace(/[\\`*_[\]<>()]/g, "").trim() || t.frame;
    return hold(`\n\n![${label}](slides/${String(n).padStart(3, "0")}.jpg)\n*${label} · [≈${clock(seconds)}](${watchUrl(options.id, seconds)})*\n\n`);
  });
  text = text.replace(/\[t=((?:\d{1,2}:)?\d{1,3}:\d{2})\]/g, (_, time: string) => {
    const seconds = parseClock(time);
    return seconds <= options.duration ? hold(at(seconds)) : "";
  });
  // Everything else that markdown could render as an image, link or HTML loses its syntax.
  text = text
    .replace(/<\/?[A-Za-z!][^>\n]*>?/g, "")
    .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    .replace(/^\s*\[[^\]\n]+\]:\s*\S.*$/gm, "")
    .replace(/\]\[/g, "] [")
    .replace(/\b(https?):\/\//gi, "$1:\u200b//")
    // Last, so that no earlier removal can glue a new image together; slides are held aside.
    .replace(/!+(?=\[|\u0000)/g, "");
  text = text.replace(/\u0000(\d+)\u0000/g, (_, i: string) => kept[Number(i)]!);
  return { markdown: `${text.replace(/\n{3,}/g, "\n\n").trim()}\n`, slides };
}

export type Usage = { model: string; input: number; cacheWrite: number; cacheRead: number; output: number; total: number; usd: number; seconds: number };

/** Reads token counts from `claude -p --output-format json`; modelUsage covers helper calls too. */
export function usageFromResult(result: Info, model: string): Usage {
  const sum = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  const perModel = Object.values(rec(result.modelUsage)).map(rec);
  const num = (v: unknown) => (typeof v === "number" ? v : 0);
  if (perModel.length) {
    for (const m of perModel) {
      sum.input += num(m.inputTokens);
      sum.cacheWrite += num(m.cacheCreationInputTokens);
      sum.cacheRead += num(m.cacheReadInputTokens);
      sum.output += num(m.outputTokens);
    }
  } else {
    const u = rec(result.usage);
    sum.input = num(u.input_tokens);
    sum.cacheWrite = num(u.cache_creation_input_tokens);
    sum.cacheRead = num(u.cache_read_input_tokens);
    sum.output = num(u.output_tokens);
  }
  return {
    model,
    ...sum,
    total: sum.input + sum.cacheWrite + sum.cacheRead + sum.output,
    usd: num(result.total_cost_usd),
    seconds: Math.round(num(result.duration_ms) / 1000),
  };
}

export const usageLine = (u: Usage): string =>
  `model=${u.model} input=${u.input} cache_write=${u.cacheWrite} cache_read=${u.cacheRead} output=${u.output} total=${u.total} usd=${u.usd.toFixed(4)} sec=${u.seconds}`;

const X_HOSTS = /^https:\/\/(?:www\.)?(?:x|twitter)\.com\//i;

/**
 * An X report is text an outside bot wrote about strangers' posts. Links to X
 * posts stay clickable; images, HTML and every other link become plain text.
 */
export function safeReport(markdown: string): string {
  const kept: string[] = [];
  const hold = (s: string) => `\u0000${kept.push(s) - 1}\u0000`;
  return markdown
    .replace(/\u0000/g, "")
    .replace(/<\/?[A-Za-z!][^>\n]*>?/g, "")
    .replace(/\[([^\]\n]*)\]\(\s*([^)\s]+)[^)\n]*\)/g, (_, label: string, url: string) => (X_HOSTS.test(url) ? hold(`[${label.replace(/[[\]]/g, "")}](${url})`) : label))
    .replace(/https?:\/\/[^\s<>()\]]+/gi, (url) => (X_HOSTS.test(url) ? hold(url) : url.replace("://", ":\u200b//")))
    .replace(/\]\[/g, "] [")
    .replace(/^\s*\[[^\]\n]+\]:.*$/gm, "")
    // Last: no "!" may stay in front of a bracket or a kept link.
    .replace(/!+(?=\[|\u0000)/g, "")
    .replace(/\u0000(\d+)\u0000/g, (_, i: string) => kept[Number(i)]!);
}
