// Running local programs and keeping the plugin's Python environment (fresh
// yt-dlp and Pillow) in the user's cache folder (CACHE_DIR). Everything there
// can be deleted: it is rebuilt on the next download.
import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { t } from "./strings";

export type RunResult = { code: number; stdout: string; stderr: string };
export type RunOptions = { cwd?: string; env?: Record<string, string>; signal?: AbortSignal; timeoutMs?: number; input?: string };
export type Runner = (bin: string, args: string[], options?: RunOptions) => Promise<RunResult>;

const DIRS = ["/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local/bin")];

/** Child processes get a short, predictable environment: no agent or bb variables. */
export function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = {
    HOME: homedir(),
    PATH: [...DIRS, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(delimiter),
    LANG: "en_US.UTF-8",
  };
  for (const key of ["USER", "LOGNAME", "TMPDIR"]) if (process.env[key]) env[key] = process.env[key]!;
  return env;
}

export const run: Runner = (bin, args, options = {}) =>
  new Promise((resolve, reject) => {
    const env = options.env ?? cleanEnv();
    // A program installed by a version manager finds its interpreter next to itself.
    if (isAbsolute(bin)) env.PATH = [env.PATH, dirname(bin)].join(delimiter);
    const child = execFile(
      bin,
      args,
      { cwd: options.cwd, env, signal: options.signal, timeout: options.timeoutMs ?? 30 * 60_000, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error && (error.name === "AbortError" || error.killed)) return reject(new Error(t.aborted(bin, error.name === "AbortError")));
        const code = error ? (typeof error.code === "number" ? error.code : 127) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) || (error ? error.message : "") });
      },
    );
    child.stdin?.end(options.input ?? "");
  });

export async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

export async function findBin(name: string): Promise<string | null> {
  for (const dir of [...DIRS, ...(process.env.PATH ?? "").split(delimiter), "/usr/bin"]) {
    if (dir && (await exists(join(dir, name)))) return join(dir, name);
  }
  return null;
}

export async function requireBin(name: string, hint: string): Promise<string> {
  const bin = await findBin(name);
  if (!bin) throw new Error(t.notFound(name, hint));
  return bin;
}

export const tail = (text: string, n = 600): string => (text.length > n ? `…${text.slice(-n)}` : text).trim();

export const CACHE_DIR = join(homedir(), process.platform === "darwin" ? "Library/Caches" : ".cache", "bb-youtube");
const VENV = join(CACHE_DIR, "venv");
export const VENV_PYTHON = join(VENV, "bin/python");
export const YTDLP = join(VENV, "bin/yt-dlp");
const PACKAGES = ["yt-dlp[default,curl-cffi]", "pillow"];

/** Creates the environment on first use; `upgrade` refreshes yt-dlp when YouTube changes. */
export async function ensureVenv(upgrade = false, signal?: AbortSignal): Promise<void> {
  const ready = (await exists(YTDLP)) && (await run(VENV_PYTHON, ["-I", "-c", "import PIL, yt_dlp"], { signal })).code === 0;
  if (ready && !upgrade) return;
  const uv = await findBin("uv");
  const step = async (bin: string, args: string[]) => {
    const r = await run(bin, args, { signal, timeoutMs: 10 * 60_000 });
    if (r.code !== 0) throw new Error(t.venvFailed(tail(r.stderr)));
  };
  const python = await requireBin("python3", "brew install python");
  if (!ready) await step(uv ?? python, uv ? ["venv", "--allow-existing", "--python", python, VENV] : ["-m", "venv", VENV]);
  const install = ["install", "--upgrade", ...PACKAGES];
  await step(uv ?? VENV_PYTHON, uv ? ["pip", ...install, "--python", VENV_PYTHON] : ["-m", "pip", ...install]);
}
