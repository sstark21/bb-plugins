// Stage 1: cache → manual subtitles → automatic subtitles in the spoken
// language → audio + whisper.cpp. YouTube limits subtitle downloads from a home
// address, so one track is asked for and a 429 switches subtitles off for a while.
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  filterLoops, metaFromInfo, parseJson3, parseWhisperJson, pickTracks, sourceLabel, transcriptMarkdown, watchUrl,
  type Meta, type Segment, type Source,
} from "./lib";
import type { Store, VideoRecord } from "./store";
import { t } from "./strings";
import { tail, type Runner } from "./tools";

export type SourceChoice = "auto" | "subs" | "whisper";

export type Deps = {
  run: Runner;
  store: Store;
  signal?: AbortSignal;
  log(message: string): void;
  stage(text: string): void;
  /** Resolved on first network use, so a cached video needs no tools at all. */
  tools(): Promise<{ ytdlp: string; deno: string | null; ffmpeg: string }>;
  /** Needed only for a video without subtitles. */
  speech(): Promise<{ whisper: string; model: string }>;
  subtitlesBlockedUntil(): Promise<number>;
  blockSubtitles(until: number): Promise<void>;
};

const BLOCK_MS = 30 * 60_000;
const RATE_LIMIT = /HTTP Error 429|Too Many Requests|IpBlocked/i;

export async function ytdlp(deps: Deps, what: string, args: string[], cwd: string) {
  const { ytdlp: bin, deno, ffmpeg } = await deps.tools();
  const base = ["--ignore-config", "--no-playlist", "--no-progress", "--ffmpeg-location", ffmpeg];
  if (deno) base.push("--js-runtimes", `deno:${deno}`);
  deps.log(`net: yt-dlp ${what}`);
  return deps.run(bin, [...base, ...args], { cwd, signal: deps.signal });
}

/** Video data as yt-dlp returns it; kept in the job folder for the later downloads. */
export async function fetchInfo(deps: Deps, id: string, work: string): Promise<Record<string, unknown>> {
  deps.stage(t.readingInfo);
  const r = await ytdlp(deps, `metadata ${id}`, ["--dump-single-json", "--skip-download", "--", watchUrl(id)], work);
  if (r.code !== 0) throw new Error(t.noData(tail(r.stderr)));
  await writeFile(join(work, "info.json"), r.stdout);
  return JSON.parse(r.stdout) as Record<string, unknown>;
}

/** Downloads from the saved data first; its links expire, so the page URL is the second try. */
export async function download(deps: Deps, id: string, what: string, args: string[], work: string) {
  const first = await ytdlp(deps, `${what} ${id}`, [...args, "--load-info-json", join(work, "info.json")], work);
  if (first.code === 0 || RATE_LIMIT.test(first.stderr)) return first;
  return ytdlp(deps, `${what} ${id} (retry)`, [...args, "--", watchUrl(id)], work);
}

async function subtitles(deps: Deps, id: string, info: Record<string, unknown>, work: string): Promise<{ segments: Segment[]; source: Source; track: string } | null> {
  const { tracks } = pickTracks(info);
  if (!tracks.length) {
    deps.log(`subtitles ${id}: none in the spoken language`);
    return null;
  }
  const until = await deps.subtitlesBlockedUntil();
  if (until > Date.now()) {
    deps.log(`subtitles ${id}: skipped, rate limited until ${new Date(until).toISOString()}`);
    return null;
  }
  for (const track of tracks) {
    deps.stage(t.downloadingSubs(track.kind === "manual", track.key));
    const flag = track.kind === "manual" ? "--write-subs" : "--write-auto-subs";
    const r = await download(deps, id, `subtitles ${track.key}`, ["--skip-download", flag, "--sub-langs", track.key, "--sub-format", "json3", "-o", "sub"], work);
    const file = (await readdir(work)).find((f) => f.startsWith("sub.") && f.endsWith(".json3"));
    if (file) {
      const segments = parseJson3(await readFile(join(work, file), "utf8"));
      await rm(join(work, file), { force: true });
      if (segments.length) return { segments, source: track.kind, track: track.key };
    }
    deps.log(`subtitles ${id}: ${track.key} failed: ${tail(r.stderr, 300) || "empty"}`);
    if (RATE_LIMIT.test(r.stderr)) {
      await deps.blockSubtitles(Date.now() + BLOCK_MS);
      return null;
    }
  }
  return null;
}

async function whisper(deps: Deps, id: string, language: string, work: string): Promise<{ segments: Segment[]; source: Source; track: string }> {
  const { ffmpeg } = await deps.tools();
  const { whisper: bin, model } = await deps.speech();
  deps.stage(t.downloadingAudio);
  const r = await download(deps, id, "audio", ["-f", "ba/b", "-o", "audio.%(ext)s"], work);
  const audio = (await readdir(work)).find((f) => f.startsWith("audio."));
  if (r.code !== 0 || !audio) throw new Error(t.audioFailed(tail(r.stderr)));
  const wav = join(work, "speech.wav");
  const converted = await deps.run(ffmpeg, ["-loglevel", "error", "-y", "-i", join(work, audio), "-vn", "-ar", "16000", "-ac", "1", wav], { signal: deps.signal });
  if (converted.code !== 0) throw new Error(`ffmpeg: ${tail(converted.stderr)}`);
  await rm(join(work, audio), { force: true });
  deps.stage(t.recognizing);
  const out = join(work, "speech");
  const w = await deps.run(bin, ["-m", model, "-l", language || "auto", "-np", "-oj", "-of", out, "-f", wav], { signal: deps.signal, timeoutMs: 3 * 3_600_000 });
  if (w.code !== 0) throw new Error(`whisper-cli: ${tail(w.stderr)}`);
  const segments = parseWhisperJson(await readFile(`${out}.json`, "utf8"));
  await rm(wav, { force: true });
  const name = model.replace(/^.*\/ggml-|\.bin$/g, "");
  return { segments, source: "whisper", track: name };
}

export async function makeTranscript(deps: Deps, id: string, work: string, options: { source?: SourceChoice; force?: boolean } = {}): Promise<{ record: VideoRecord; cached: boolean }> {
  const known = await deps.store.record(id);
  if (known && !options.force) return { record: known, cached: true };
  const info = await fetchInfo(deps, id, work);
  if (info.id !== id) throw new Error(t.otherVideo(String(info.id)));
  if (info.is_live) throw new Error(t.liveStream);
  const meta: Meta = metaFromInfo(info);
  const choice = options.source ?? "auto";
  let got = choice === "whisper" ? null : await subtitles(deps, id, info, work);
  if (!got) {
    if (choice === "subs") throw new Error(t.noSubs);
    got = await whisper(deps, id, pickTracks(info).language, work);
  }
  const filtered = got.source === "whisper" ? filterLoops(got.segments) : { segments: got.segments, removed: 0 };
  if (!filtered.segments.length) throw new Error(t.emptyText);
  const label = sourceLabel(got.source, got.track);
  const record: VideoRecord = {
    meta,
    transcript: { source: got.source, track: got.track, label, loopsRemoved: filtered.removed, at: Date.now() },
    // A redone transcript keeps the summary that was already paid for.
    ...(known?.summary ? { summary: known.summary } : {}),
  };
  await deps.store.write(id, "segments.json", JSON.stringify(filtered.segments));
  await deps.store.write(id, "transcript.md", transcriptMarkdown(meta, filtered.segments, label));
  await deps.store.save(id, record);
  deps.log(`transcript ${id}: ${label}, ${filtered.segments.length} segments, loops removed ${filtered.removed}`);
  return { record, cached: false };
}
