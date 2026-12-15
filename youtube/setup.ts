// What the plugin needs from the machine: a check of the programs and a download
// of a whisper.cpp model, pinned to one revision and verified by its checksum.
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { t } from "./strings";
import { exists, findBin } from "./tools";

const MODEL_DIR = join(homedir(), ".local/share/whisper-models");
const REVISION = "5359861c739e955e79d9a303bcbc70fb988958b1";

export const MODELS = {
  "large-v3-turbo": { size: "1.6 GB", sha256: "1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69" },
  base: { size: "148 MB", sha256: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe" },
} as const;
export type ModelName = keyof typeof MODELS;

export const modelPath = (name: ModelName): string => join(MODEL_DIR, `ggml-${name}.bin`);
export const modelUrl = (name: ModelName): string => `https://huggingface.co/ggerganov/whisper.cpp/resolve/${REVISION}/ggml-${name}.bin`;

export const DEFAULT_WHISPER_MODEL = modelPath("large-v3-turbo");

/** Writes to a ".part" file and renames it only when the checksum matches. */
export async function download(url: string, target: string, sha256: string, signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  const part = `${target}.part`;
  const hash = createHash("sha256");
  try {
    const response = await fetcher(url, { signal });
    if (!response.ok || !response.body) throw new Error(t.cli.downloadFailed(`HTTP ${response.status}`));
    const measure = new Transform({
      transform(chunk, _encoding, done) {
        hash.update(chunk as Buffer);
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), measure, createWriteStream(part), { signal });
    if (hash.digest("hex") !== sha256) throw new Error(t.cli.badChecksum);
    await rename(part, target);
  } finally {
    await rm(part, { force: true });
  }
}

export type Check = { name: string; path: string | null; required: boolean; hint: string };

/** Whisper is optional: it is used only for a video without subtitles or when YouTube limits them. */
export async function doctor(whisperModel: string): Promise<Check[]> {
  const program = async (name: string, required: boolean, hint: string): Promise<Check> => ({ name, path: await findBin(name), required, hint });
  return [
    await program("python3", true, "brew install python"),
    await program("ffmpeg", true, "brew install ffmpeg"),
    await program("deno", true, "brew install deno"),
    await program("claude", true, t.claudeHint),
    await program("uv", false, "brew install uv"),
    await program("whisper-cli", false, "brew install whisper-cpp"),
    { name: "whisper model", path: (await exists(whisperModel)) ? whisperModel : null, required: false, hint: "bb youtube setup --model large-v3-turbo" },
  ];
}
