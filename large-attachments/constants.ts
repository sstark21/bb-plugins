// Shared by server.ts, lib.ts and app.tsx; no node-only imports so the browser bundle can use it.

/** Raw bytes per upload chunk; base64 makes the RPC payload ~4/3 of this. */
export const CHUNK_BYTES = 2 * 1024 * 1024;
export const MB = 1024 * 1024;
/** bb's own composer limit and the default threshold, MB. */
export const DEFAULT_THRESHOLD_MB = 35;
/** Default cap for the fallback upload, MB. */
export const DEFAULT_MAX_UPLOAD_MB = 4096;
/** How long an uploaded copy is kept, days. */
export const DEFAULT_RETENTION_DAYS = 7;
/** Folders walked when Spotlight finds nothing; one per line, "~" is the home folder. */
export const DEFAULT_SEARCH_FOLDERS = [
  "~/Downloads",
  "~/Desktop",
  "~/Documents",
  "~/Movies",
  "~/Videos",
  "~/Pictures",
  "~/Music",
  "/tmp",
  "/Volumes",
].join("\n");
