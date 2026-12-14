// Pure and filesystem helpers for the large-attachments plugin (kept apart from server.ts so tests can import them).
import { execFile } from "node:child_process";
import { readdir, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { z } from "zod";

export const fileInfo = z.object({
  name: z.string().min(1).max(1024),
  size: z.number().int().nonnegative(),
  lastModified: z.number().nonnegative(),
});
export type FileInfo = z.infer<typeof fileInfo>;


export { CHUNK_BYTES } from "./constants";

export const MTIME_TOLERANCE_MS = 2_000;
export const DAY_MS = 24 * 3600 * 1000;

function run(cmd: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (_err, stdout) => resolve(stdout ?? ""));
  });
}

export async function matches(path: string, f: FileInfo): Promise<{ exact: boolean } | null> {
  try {
    const s = await stat(path);
    if (!s.isFile() || s.size !== f.size) return null;
    return { exact: Math.abs(s.mtimeMs - f.lastModified) <= MTIME_TOLERANCE_MS };
  } catch {
    return null;
  }
}

/** Escape a value for a Spotlight query string literal. */
export const mdQuote = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

export async function spotlightCandidates(name: string): Promise<string[]> {
  if (process.platform !== "darwin") return [];
  const out = await run("mdfind", [`kMDItemFSName == "${mdQuote(name)}"`], 5_000);
  return out.split("\n").filter(Boolean);
}

/** Parses the search folders setting: one path per line, "~" is the home folder, relative lines are ignored. */
export function parseSearchFolders(value: string, home: string = homedir()): string[] {
  const folders = value
    .split("\n")
    .map((line) => line.trim().replace(/^~(?=$|\/)/, home))
    .filter((line) => isAbsolute(line));
  return [...new Set(folders)];
}

/** Bounded breadth-first walk of the folders people drag files from. */
export async function walkCandidates(
  name: string,
  deadline: number,
  stop: (path: string) => Promise<boolean>,
  roots: string[],
): Promise<string[]> {
  const found: string[] = [];
  let queue: Array<{ dir: string; depth: number }> = roots.map((dir) => ({ dir, depth: 0 }));
  let visited = 0;
  while (queue.length > 0 && Date.now() < deadline && visited < 20_000) {
    const next: typeof queue = [];
    for (const { dir, depth } of queue) {
      if (Date.now() >= deadline) break;
      visited++;
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (e.name === name && (e.isFile() || e.isSymbolicLink())) {
          const p = join(dir, e.name);
          found.push(p);
          if (await stop(p)) return found;
        }
        else if (e.isDirectory() && depth < 4 && !e.name.startsWith(".") && e.name !== "node_modules" && !e.name.endsWith(".app")) {
          next.push({ dir: join(dir, e.name), depth: depth + 1 });
        }
      }
    }
    queue = next;
  }
  return found;
}

export type Finders = {
  spotlight: (name: string) => Promise<string[]>;
  walk: (name: string, stop: (path: string) => Promise<boolean>) => Promise<string[]>;
};

export const diskFinders = (roots: string[]): Finders => ({
  spotlight: spotlightCandidates,
  walk: (name, stop) => walkCandidates(name, Date.now() + 4_000, stop, roots),
});

export async function resolveOne(f: FileInfo, finders: Finders): Promise<string | null> {
  if (f.name.includes("/") || f.name.includes("\0")) return null;
  let sizeOnly: string | null = null;
  const pick = async (paths: string[]) => {
    for (const p of paths) {
      const m = await matches(p, f);
      if (m?.exact) return p;
      if (m && sizeOnly === null) sizeOnly = p;
    }
    return null;
  };
  const fromSpotlight = await pick(await finders.spotlight(f.name));
  if (fromSpotlight) return fromSpotlight;
  // Spotlight misses fresh, excluded or hidden folders: walk the configured
  // ones, stopping at the first exact match.
  const fromWalk = await pick(await finders.walk(f.name, async (p) => (await matches(p, f))?.exact === true));
  // Name + size with a different mtime is still a strong match (some drag
  // sources report the drop time); an exact mtime wins when there is one.
  return fromWalk ?? sizeOnly;
}


/** Idle time after which an in-memory upload session is dropped. */
export const UPLOAD_IDLE_MS = 10 * 60_000;

/** File name to write an upload under: no directories, no NUL, never empty. */
export function uploadFileName(name: string): string {
  const base = basename(name).replace(/[\0/]/g, "_");
  // "." and ".." would name the upload directory itself or its parent.
  return base === "" || base === "." || base === ".." ? "file" : base;
}

/** Per-upload directory name: date + first 8 chars of the id. */
export function uploadDirName(now: Date, uploadId: string): string {
  return `${now.toISOString().slice(0, 10)}-${uploadId.slice(0, 8)}`;
}

/** Throws unless a chunk of `byteLength` bytes at `offset` is the next valid piece of the upload. */
export function validateChunk(u: { received: number; size: number }, offset: number, byteLength: number): void {
  if (offset !== u.received) throw new Error(`Out-of-order chunk: expected offset ${u.received}, got ${offset}`);
  if (u.received + byteLength > u.size) throw new Error("Chunk exceeds declared file size");
}

/** An upload is kept only when it was not aborted and every declared byte arrived. */
export function uploadComplete(u: { received: number; size: number }, abort?: boolean): boolean {
  return !abort && u.received === u.size;
}

export const idleExpired = (touched: number, now: number): boolean => now - touched > UPLOAD_IDLE_MS;
export const retentionExpired = (mtimeMs: number, now: number, days: number): boolean => now - mtimeMs > days * DAY_MS;

/** Removes upload folders older than the retention period; returns the removed folder names. */
export async function sweepUploadsDir(uploadsDir: string, now: number, days: number): Promise<string[]> {
  const removed: string[] = [];
  try {
    for (const d of await readdir(uploadsDir)) {
      const p = join(uploadsDir, d);
      const s = await stat(p).catch(() => null);
      if (s && retentionExpired(s.mtimeMs, now, days)) {
        await rm(p, { recursive: true, force: true });
        removed.push(d);
      }
    }
  } catch {
    /* no uploads yet */
  }
  return removed;
}
