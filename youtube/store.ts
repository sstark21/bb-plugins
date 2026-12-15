// One folder per video under the plugin's files directory:
//   meta.json  segments.json  transcript.md  summary.md  slides/NNN.jpg
// A file is there only when its stage finished, so presence is the cache.
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Meta, Segment, Source, Usage } from "./lib";

export type VideoRecord = {
  meta: Meta;
  transcript: { source: Source; track: string; label: string; loopsRemoved: number; at: number };
  summary?: { at: number; usage: Usage; slides: number };
};

export class Store {
  constructor(readonly root: string) {}

  dir(id: string): string {
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) throw new Error(`Bad video id: ${id}`);
    return join(this.root, id);
  }

  path(id: string, ...parts: string[]): string {
    return join(this.dir(id), ...parts);
  }

  async record(id: string): Promise<VideoRecord | null> {
    const text = await readFile(this.path(id, "meta.json"), "utf8").catch(() => null);
    return text ? (JSON.parse(text) as VideoRecord) : null;
  }

  async text(id: string, name: "transcript.md" | "summary.md"): Promise<string | null> {
    return readFile(this.path(id, name), "utf8").catch(() => null);
  }

  async segments(id: string): Promise<Segment[]> {
    return JSON.parse(await readFile(this.path(id, "segments.json"), "utf8")) as Segment[];
  }

  /** Replaces a file in one step, so a reader never sees half of it. */
  async write(id: string, name: string, content: string): Promise<void> {
    await mkdir(this.dir(id), { recursive: true });
    const target = this.path(id, name);
    await writeFile(`${target}.tmp`, content);
    await rename(`${target}.tmp`, target);
  }

  async save(id: string, record: VideoRecord): Promise<void> {
    await this.write(id, "meta.json", JSON.stringify(record, null, 1));
  }

  async list(): Promise<VideoRecord[]> {
    const names = await readdir(this.root).catch(() => []);
    const records = await Promise.all(names.filter((n) => /^[A-Za-z0-9_-]{11}$/.test(n)).map((n) => this.record(n)));
    return records
      .filter((r): r is VideoRecord => r !== null)
      .sort((a, b) => (b.summary?.at ?? b.transcript.at) - (a.summary?.at ?? a.transcript.at));
  }
}
