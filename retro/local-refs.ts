// Built-in replacement for the former per-repo `--check` shell command: committed
// text must not point at local-only files (the path entries of .git/info/exclude),
// because they never reach the remote. Pure; the caller reads git.

const IGNORE_FILES = new Set([".gitignore", ".dockerignore", ".prettierignore", ".eslintignore", ".npmignore"]);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function localOnlyRe(exclude: string): RegExp | null {
  const paths: string[] = [];
  for (const raw of exclude.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.replaceAll("**/", "").includes("*")) continue;
    const p = line.replaceAll("**/", "").replace(/^\/+|\/+$/g, "");
    if (!p) continue;
    // A bare word directory (e.g. /landing/) is only a path when written with a slash.
    paths.push(line.endsWith("/") && !p.includes(".") && !p.includes("/") ? `${escapeRe(p)}/` : escapeRe(p));
  }
  return paths.length ? new RegExp(`(?<![A-Za-z0-9_./-])(${paths.join("|")})(?![A-Za-z0-9_-])`) : null;
}

/** `file:line` hits among the lines a `git diff -U0` adds. */
export function localRefs(exclude: string, diff: string): string[] {
  const re = localOnlyRe(exclude);
  if (!re) return [];
  const hits: string[] = [];
  let file = "";
  let line = 0;
  let inHunk = false;
  for (const l of diff.split("\n")) {
    if (l.startsWith("diff --git ")) inHunk = false;
    else if (!inHunk && l.startsWith("+++ ")) file = l.slice(4).replace(/^b\//, "");
    else if (l.startsWith("@@")) {
      inHunk = true;
      line = Number(/\+(\d+)/.exec(l)?.[1] ?? 0);
    } else if (inHunk && l.startsWith("+")) {
      if (!IGNORE_FILES.has(file.split("/").pop()!) && re.test(l.slice(1))) hits.push(`${file}:${line}: ${l.slice(1, 201)}`);
      line++;
    }
  }
  return hits;
}
