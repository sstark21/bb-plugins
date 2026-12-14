import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MTIME_TOLERANCE_MS, UPLOAD_IDLE_MS, fileInfo, idleExpired, matches, mdQuote, parseSearchFolders, resolveOne, retentionExpired,
  sweepUploadsDir, uploadComplete, uploadDirName, uploadFileName, validateChunk, walkCandidates, type Finders,
} from "./lib";

const DAY = 24 * 3600 * 1000;
let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "la-test-"));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Writes a file of `size` bytes with a fixed mtime; returns the path. */
async function mk(dir: string, name: string, size: number, mtimeMs: number): Promise<string> {
  await mkdir(dir, { recursive: true });
  const p = join(dir, name);
  await writeFile(p, Buffer.alloc(size, 1));
  await utimes(p, mtimeMs / 1000, mtimeMs / 1000);
  return p;
}

const T = Date.parse("2026-11-01T10:00:00Z");

describe("matches", () => {
  test("same size and mtime within tolerance is exact", async () => {
    const p = await mk(join(root, "m1"), "a.bin", 10, T);
    expect(await matches(p, { name: "a.bin", size: 10, lastModified: T })).toEqual({ exact: true });
    expect(await matches(p, { name: "a.bin", size: 10, lastModified: T + MTIME_TOLERANCE_MS })).toEqual({ exact: true });
  });
  test("same size, mtime off by more than tolerance is a size-only match", async () => {
    const p = await mk(join(root, "m2"), "a.bin", 10, T);
    expect(await matches(p, { name: "a.bin", size: 10, lastModified: T + MTIME_TOLERANCE_MS + 1000 })).toEqual({ exact: false });
  });
  test("different size, missing file or directory is no match", async () => {
    const p = await mk(join(root, "m3"), "a.bin", 10, T);
    expect(await matches(p, { name: "a.bin", size: 11, lastModified: T })).toBeNull();
    expect(await matches(join(root, "nope"), { name: "nope", size: 0, lastModified: T })).toBeNull();
    expect(await matches(join(root, "m3"), { name: "m3", size: 0, lastModified: T })).toBeNull();
  });
});

describe("mdQuote", () => {
  test("escapes backslashes and double quotes", () => {
    expect(mdQuote('a"b')).toBe('a\\"b');
    expect(mdQuote("a\\b")).toBe("a\\\\b");
    expect(mdQuote('\\"')).toBe('\\\\\\"');
    expect(mdQuote("plain.mov")).toBe("plain.mov");
  });
});

describe("walkCandidates", () => {
  test("finds files by exact name, including in subfolders and via symlink", async () => {
    const r = join(root, "walk1");
    const a = await mk(join(r, "x"), "movie.mov", 1, T);
    const b = await mk(join(r, "x", "y"), "movie.mov", 1, T);
    await mk(r, "other.mov", 1, T);
    await symlink(a, join(r, "movie.mov"));
    const found = await walkCandidates("movie.mov", Date.now() + 5000, async () => false, [r]);
    expect(found.sort()).toEqual([a, b, join(r, "movie.mov")].sort());
  });
  test("skips hidden folders, node_modules and .app bundles; limits depth to 4", async () => {
    const r = join(root, "walk2");
    await mk(join(r, ".hidden"), "f.bin", 1, T);
    await mk(join(r, "node_modules"), "f.bin", 1, T);
    await mk(join(r, "Foo.app"), "f.bin", 1, T);
    const ok = await mk(join(r, "d1", "d2", "d3", "d4"), "f.bin", 1, T);
    await mk(join(r, "d1", "d2", "d3", "d4", "d5"), "f.bin", 1, T);
    expect(await walkCandidates("f.bin", Date.now() + 5000, async () => false, [r])).toEqual([ok]);
  });
  test("stops at the first path the stop callback accepts", async () => {
    const r = join(root, "walk3");
    const a = await mk(join(r, "a"), "f.bin", 1, T);
    await mk(join(r, "b"), "f.bin", 1, T);
    const found = await walkCandidates("f.bin", Date.now() + 5000, async () => true, [r]);
    expect(found).toHaveLength(1);
    expect(found[0]).toStartWith(r);
    expect(a).toBeString();
  });
  test("missing roots and an expired deadline yield nothing", async () => {
    expect(await walkCandidates("f.bin", Date.now() + 5000, async () => false, [join(root, "absent")])).toEqual([]);
    const r = join(root, "walk4");
    await mk(r, "f.bin", 1, T);
    expect(await walkCandidates("f.bin", Date.now() - 1, async () => false, [r])).toEqual([]);
  });
});

describe("resolveOne", () => {
  const none: Finders = { spotlight: async () => [], walk: async () => [] };
  const info = (name: string, size: number, lastModified = T) => ({ name, size, lastModified });

  test("rejects names with a slash or NUL without searching", async () => {
    let called = false;
    const spy: Finders = { spotlight: async () => ((called = true), []), walk: async () => [] };
    expect(await resolveOne(info("a/b.bin", 1), spy)).toBeNull();
    expect(await resolveOne(info("a\0b.bin", 1), spy)).toBeNull();
    expect(called).toBe(false);
  });
  test("returns null when nothing is found", async () => {
    expect(await resolveOne(info("a.bin", 1), none)).toBeNull();
  });
  test("exact Spotlight hit wins over earlier size-only hit", async () => {
    const dir = join(root, "res1");
    const stale = await mk(join(dir, "s"), "v.bin", 5, T - 3600_000);
    const good = await mk(join(dir, "g"), "v.bin", 5, T);
    const got = await resolveOne(info("v.bin", 5), { spotlight: async () => [stale, good], walk: async () => [] });
    expect(got).toBe(good);
  });
  test("candidates with a different size are ignored", async () => {
    const p = await mk(join(root, "res2"), "v.bin", 5, T);
    expect(await resolveOne(info("v.bin", 6), { spotlight: async () => [p], walk: async () => [p] })).toBeNull();
  });
  test("falls back to the walk when Spotlight finds nothing", async () => {
    const p = await mk(join(root, "res3"), "v.bin", 5, T);
    expect(await resolveOne(info("v.bin", 5), { spotlight: async () => [], walk: async () => [p] })).toBe(p);
  });
  test("a size-only match is accepted when there is no exact one", async () => {
    const p = await mk(join(root, "res4"), "v.bin", 5, T - 3600_000);
    expect(await resolveOne(info("v.bin", 5), { spotlight: async () => [], walk: async () => [p] })).toBe(p);
    expect(await resolveOne(info("v.bin", 5), { spotlight: async () => [p], walk: async () => [] })).toBe(p);
  });
  test("walk is asked to stop on an exact match only", async () => {
    const exact = await mk(join(root, "res5a"), "v.bin", 5, T);
    const sizeOnly = await mk(join(root, "res5b"), "v.bin", 5, T - 3600_000);
    let stopExact: boolean | undefined;
    let stopSize: boolean | undefined;
    await resolveOne(info("v.bin", 5), {
      spotlight: async () => [],
      walk: async (_n, stop) => {
        stopSize = await stop(sizeOnly);
        stopExact = await stop(exact);
        return [];
      },
    });
    expect([stopSize, stopExact]).toEqual([false, true]);
  });
  test("an exact walk match beats a size-only Spotlight hit", async () => {
    const stale = await mk(join(root, "res6a"), "v.bin", 5, T - 3600_000);
    const good = await mk(join(root, "res6b"), "v.bin", 5, T);
    expect(await resolveOne(info("v.bin", 5), { spotlight: async () => [stale], walk: async () => [good] })).toBe(good);
  });
});

describe("parseSearchFolders", () => {
  test("expands ~, trims, drops blanks, relative lines and duplicates", () => {
    expect(parseSearchFolders("~/Downloads\n  /tmp  \n\nrelative/dir\n~\n~other\n/tmp", "/h")).toEqual(["/h/Downloads", "/tmp", "/h"]);
  });
});

describe("upload name and chunk validation", () => {
  test("uploadFileName keeps the base name only", () => {
    expect(uploadFileName("video.mov")).toBe("video.mov");
    expect(uploadFileName("../../etc/passwd")).toBe("passwd");
    expect(uploadFileName("/abs/dir/file.bin")).toBe("file.bin");
    expect(uploadFileName("a\0b.bin")).toBe("a_b.bin");
    expect(uploadFileName("\u0442\u0435\u0441\u0442 file.mp4")).toBe("\u0442\u0435\u0441\u0442 file.mp4");
  });
  test("uploadFileName never returns an empty name", () => {
    expect(uploadFileName("")).toBe("file");
    expect(uploadFileName("dir/")).toBe("dir");
    expect(uploadFileName("..")).toBe("file");
    expect(uploadFileName(".")).toBe("file");
  });
  test("uploadDirName is date plus 8 chars of the id", () => {
    expect(uploadDirName(new Date("2026-11-27T23:59:59Z"), "12345678-aaaa-bbbb-cccc-dddddddddddd")).toBe("2026-11-27-12345678");
  });
  test("validateChunk accepts in-order chunks up to the declared size", () => {
    expect(() => validateChunk({ received: 0, size: 10 }, 0, 10)).not.toThrow();
    expect(() => validateChunk({ received: 4, size: 10 }, 4, 6)).not.toThrow();
  });
  test("validateChunk rejects wrong offsets and overflow", () => {
    expect(() => validateChunk({ received: 4, size: 10 }, 0, 1)).toThrow("expected offset 4, got 0");
    expect(() => validateChunk({ received: 4, size: 10 }, 5, 1)).toThrow("Out-of-order");
    expect(() => validateChunk({ received: 4, size: 10 }, 4, 7)).toThrow("exceeds declared file size");
  });
  test("uploadComplete needs all bytes and no abort", () => {
    expect(uploadComplete({ received: 10, size: 10 })).toBe(true);
    expect(uploadComplete({ received: 9, size: 10 })).toBe(false);
    expect(uploadComplete({ received: 10, size: 10 }, true)).toBe(false);
    expect(uploadComplete({ received: 0, size: 0 })).toBe(true);
  });
  test("chunks assemble into the original bytes", () => {
    const data = Buffer.from("hello world, chunked");
    const u = { received: 0, size: data.length };
    const out: Buffer[] = [];
    for (let off = 0; off < data.length; off += 7) {
      const piece = data.subarray(off, off + 7);
      validateChunk(u, off, piece.length);
      out.push(Buffer.from(piece.toString("base64"), "base64"));
      u.received += piece.length;
    }
    expect(Buffer.concat(out).equals(data)).toBe(true);
    expect(uploadComplete(u)).toBe(true);
  });
});

describe("fileInfo schema", () => {
  test("accepts a normal file and rejects bad ones", () => {
    expect(fileInfo.safeParse({ name: "a.mov", size: 1, lastModified: 0 }).success).toBe(true);
    expect(fileInfo.safeParse({ name: "", size: 1, lastModified: 0 }).success).toBe(false);
    expect(fileInfo.safeParse({ name: "a", size: -1, lastModified: 0 }).success).toBe(false);
    expect(fileInfo.safeParse({ name: "a", size: 1.5, lastModified: 0 }).success).toBe(false);
    expect(fileInfo.safeParse({ name: "x".repeat(1025), size: 1, lastModified: 0 }).success).toBe(false);
  });
});

describe("retention", () => {
  const now = T;
  test("idle sessions expire after 10 minutes", () => {
    expect(idleExpired(now - UPLOAD_IDLE_MS, now)).toBe(false);
    expect(idleExpired(now - UPLOAD_IDLE_MS - 1, now)).toBe(true);
  });
  test("folders expire after the configured number of days", () => {
    expect(retentionExpired(now - 7 * DAY, now, 7)).toBe(false);
    expect(retentionExpired(now - 7 * DAY - 1, now, 7)).toBe(true);
    expect(retentionExpired(now - 2 * DAY, now, 1)).toBe(true);
  });
  test("sweepUploadsDir removes only folders older than 7 days", async () => {
    const dir = join(root, "uploads");
    const old = join(dir, "2026-10-01-aaaaaaaa");
    const fresh = join(dir, "2026-10-30-bbbbbbbb");
    await mkdir(old, { recursive: true });
    await mkdir(fresh, { recursive: true });
    await writeFile(join(old, "f.bin"), "x");
    await utimes(old, (now - 8 * DAY) / 1000, (now - 8 * DAY) / 1000);
    await utimes(fresh, (now - 6 * DAY) / 1000, (now - 6 * DAY) / 1000);
    expect(await sweepUploadsDir(dir, now, 7)).toEqual(["2026-10-01-aaaaaaaa"]);
    expect(await readdir(dir)).toEqual(["2026-10-30-bbbbbbbb"]);
  });
  test("sweepUploadsDir tolerates a missing uploads folder", async () => {
    expect(await sweepUploadsDir(join(root, "never-created"), now, 7)).toEqual([]);
  });
});
