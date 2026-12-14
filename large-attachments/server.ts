// bb-plugin-large-attachments — backend.
//
// bb's composer refuses attachments over 35 MB (hard-coded in the core upload
// path). The frontend (app.tsx) intercepts such files before the composer
// sees them and asks this backend where the file lives on disk. The browser
// never knows the real path (Electron 44 removed File.path and bb's preload
// does not expose webUtils.getPathForFile), so we find it by name + size +
// mtime: Spotlight first (macOS), then a bounded walk of the configured folders.
//
// When the file is not on this machine (web or phone client, remote access)
// the frontend can stream it here in chunks instead; we write it under the
// plugin's data dir and return that path.
import { randomUUID } from "node:crypto";
import { mkdir, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  DEFAULT_MAX_UPLOAD_MB,
  DEFAULT_RETENTION_DAYS,
  DEFAULT_SEARCH_FOLDERS,
  DEFAULT_THRESHOLD_MB,
  MB,
} from "./constants";
import {
  CHUNK_BYTES,
  diskFinders,
  fileInfo,
  idleExpired,
  parseSearchFolders,
  resolveOne,
  sweepUploadsDir,
  uploadComplete,
  uploadDirName,
  uploadFileName,
  validateChunk,
  type FileInfo,
} from "./lib";
export type { FileInfo };
export { CHUNK_BYTES };

export const rpcContract = defineRpcContract({
  resolve: {
    input: z.object({ files: z.array(fileInfo).min(1).max(50) }),
    output: z.object({ paths: z.array(z.string().nullable()) }),
  },
  upload_begin: {
    input: fileInfo,
    output: z.object({ uploadId: z.string(), path: z.string() }),
  },
  upload_chunk: {
    input: z.object({ uploadId: z.string().uuid(), offset: z.number().int().nonnegative(), data: z.string().max(CHUNK_BYTES * 2) }),
    output: z.object({ received: z.number() }),
  },
  upload_end: {
    input: z.object({ uploadId: z.string().uuid(), abort: z.boolean().optional() }),
    output: z.object({ path: z.string().nullable() }),
  },
});

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    language: {
      type: "select",
      label: "Language",
      description: "Language of the plugin's notifications. Auto follows the browser and falls back to English.",
      options: ["auto", "en", "ru"],
      experimental_optionLabels: { auto: "Auto", en: "English", ru: "Russian" },
      default: "auto",
    },
    thresholdMb: {
      type: "number",
      label: "Threshold, MB",
      description: "Files larger than this go in as a path instead of an attachment. bb's own limit is 35 MB.",
      default: DEFAULT_THRESHOLD_MB,
    },
    searchFolders: {
      type: "string",
      label: "Folders to search",
      description: "One folder per line, ~ is the home folder. Searched up to 4 levels deep. On macOS Spotlight is tried first.",
      experimental_multiline: true,
      default: DEFAULT_SEARCH_FOLDERS,
    },
    uploadFallback: {
      type: "boolean",
      label: "Upload when the file is not on this machine",
      description: "Web, phone or remote client: stream the file to the bb server in chunks and insert the server path.",
      default: true,
    },
    maxUploadMb: {
      type: "number",
      label: "Max fallback upload, MB",
      default: DEFAULT_MAX_UPLOAD_MB,
    },
    retentionDays: {
      type: "number",
      label: "Keep uploaded files, days",
      default: DEFAULT_RETENTION_DAYS,
    },
  });
  // Read on every use, so changes apply without a reload.
  const config = async () => {
    const values = await settings.get();
    return {
      uploadFallback: values.uploadFallback,
      maxUploadBytes: Math.max(1, values.maxUploadMb || DEFAULT_MAX_UPLOAD_MB) * MB,
      retentionDays: Math.max(1, values.retentionDays || DEFAULT_RETENTION_DAYS),
      searchFolders: parseSearchFolders(values.searchFolders),
    };
  };

  const uploadsDir = join(bb.server.experimental_dataDir, "plugins", "large-attachments", "uploads");
  type Upload = { path: string; size: number; received: number; fd: Awaited<ReturnType<typeof open>>; touched: number };
  const uploads = new Map<string, Upload>();

  const sweep = async () => {
    const now = Date.now();
    for (const [id, u] of uploads) {
      if (idleExpired(u.touched, now)) {
        uploads.delete(id);
        await u.fd.close().catch(() => {});
        await rm(join(u.path, ".."), { recursive: true, force: true }).catch(() => {});
      }
    }
    await sweepUploadsDir(uploadsDir, now, (await config()).retentionDays);
  };
  void sweep();
  const timer = setInterval(() => void sweep(), 60 * 60_000);
  bb.onDispose(async () => {
    clearInterval(timer);
    for (const u of uploads.values()) await u.fd.close().catch(() => {});
    uploads.clear();
  });

  bb.rpc.register(rpcContract, {
    async resolve({ files }) {
      const finders = diskFinders((await config()).searchFolders);
      const paths = await Promise.all(files.map((f) => resolveOne(f, finders).catch(() => null)));
      bb.log.info(`resolve: ${files.map((f, i) => `${f.name} → ${paths[i] ?? "not found"}`).join("; ")}`);
      return { paths };
    },
    async upload_begin(f) {
      const { uploadFallback, maxUploadBytes } = await config();
      if (!uploadFallback) throw new Error("Upload fallback is turned off in the plugin settings");
      if (f.size > maxUploadBytes) throw new Error(`File is over the ${Math.round(maxUploadBytes / MB)} MB upload cap`);
      const uploadId = randomUUID();
      const dir = join(uploadsDir, uploadDirName(new Date(), uploadId));
      await mkdir(dir, { recursive: true });
      const path = join(dir, uploadFileName(f.name));
      const fd = await open(path, "w");
      uploads.set(uploadId, { path, size: f.size, received: 0, fd, touched: Date.now() });
      return { uploadId, path };
    },
    async upload_chunk({ uploadId, offset, data }) {
      const u = uploads.get(uploadId);
      if (!u) throw new Error("Unknown or expired upload");
      const buf = Buffer.from(data, "base64");
      validateChunk(u, offset, buf.length);
      await u.fd.write(buf, 0, buf.length, offset);
      u.received += buf.length;
      u.touched = Date.now();
      return { received: u.received };
    },
    async upload_end({ uploadId, abort }) {
      const u = uploads.get(uploadId);
      if (!u) return { path: null };
      uploads.delete(uploadId);
      await u.fd.close();
      if (!uploadComplete(u, abort)) {
        await rm(join(u.path, ".."), { recursive: true, force: true });
        return { path: null };
      }
      return { path: u.path };
    },
  });

  bb.log.info(`loaded: uploads in ${uploadsDir}`);
}
