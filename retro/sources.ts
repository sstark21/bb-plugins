// Two extra digest sources, both aimed at mistakes that come back:
//   - blocking findings from review threads;
//   - fixes that landed shortly after a merge and touched the same files.
// Pure functions only; server.ts does the bb and git calls. Word lists: words.ts.
import { CLOSED_RE, EMPTY_RE, FINDING_RE, FIX_TITLE_RE, REVIEW_TITLE_RE, normalizeLetters, RULE_RE, STOP_STEMS, WORD_RE } from "./words";

// ---------------------------------------------------------------- thread log

/** Blocks of `bb thread log --format minimal`: «── Kind ───» headers and their lines. */
export function splitBlocks(log: string): { kind: string; body: string[] }[] {
  const blocks: { kind: string; body: string[] }[] = [];
  for (const line of log.split("\n")) {
    const head = /^── (.+?) ─+$/.exec(line);
    if (head) blocks.push({ kind: head[1]!, body: [] });
    else blocks.at(-1)?.body.push(line);
  }
  return blocks;
}

export function cut(s: string, n: number): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

// ---------------------------------------------------------------- review findings

export type Finding = { threadId: string; pr: string; date: string; text: string };

const ITEM_RE = /^\s*([-*•]\s+|\d+[.)]\s+|#{1,6}\s|\|)/;

/** Blocking findings and the count of decision_needed in one review thread's log. */
export function parseFindings(log: string): { blocking: string[]; decisions: number } {
  const blocking: string[] = [];
  const seen = new Set<string>();
  let decisions = 0;
  for (const block of splitBlocks(log)) {
    if (block.kind !== "Assistant") continue;
    for (let i = 0; i < block.body.length; i++) {
      const m = FINDING_RE.exec(block.body[i]!);
      if (!m) continue;
      // «`blocking:` text» leaves the closing backtick, «**blocking:** text» the stars.
      let text = m[2]!.replace(/^(\*\*|`(?=\s|$))/, "").trim();
      // A short headline continues on the indented lines below it.
      for (let j = i + 1; text.length < 80 && j < block.body.length; j++) {
        const next = block.body[j]!;
        if (!next.trim() || (ITEM_RE.test(next) && !/^\s{2,}/.test(next))) break;
        text = `${text} ${next.trim()}`.trim();
      }
      text = text.replace(/\*\*/g, "").trim();
      if (text.length < 15 || EMPTY_RE.test(text) || CLOSED_RE.test(text)) continue;
      const key = text.toLowerCase().replace(/\s+/g, " ").slice(0, 80);
      if (seen.has(key)) continue; // the same report quoted twice in one thread
      seen.add(key);
      if (m[1]!.toLowerCase() === "blocking") blocking.push(cut(text, 320));
      else decisions++;
    }
  }
  return { blocking, decisions };
}

export function isReviewTitle(title: string | null): boolean {
  return REVIEW_TITLE_RE.test(title ?? "");
}

/** One PR has several review rounds, so repeats are counted per PR, not per thread. */
export function prKey(title: string | null, threadId: string): string {
  const t = title ?? "";
  const pr = /([\w.-]*)#(\d+)/.exec(t);
  if (pr) return `${pr[1]}#${pr[2]}`;
  return /\b[A-Z]{2,}-\d+\b/.exec(t)?.[0] ?? threadId;
}

// ---------------------------------------------------------------- similarity

/** The user's own rule names (setting `rulePattern`), or null when empty or not a valid pattern. */
export function rulePattern(source: string): RegExp | null {
  if (!source.trim()) return null;
  try {
    return new RegExp(source.trim(), "gi");
  } catch {
    return null;
  }
}

/** Rules a finding cites: two findings naming one rule are about the same kind of mistake. */
export function ruleRefs(text: string, extra: RegExp | null = null): string[] {
  const found = [...(text.match(RULE_RE) ?? []), ...((extra && text.match(extra)) || [])];
  return [...new Set(found.map((r) => r.toLowerCase().replace(/[`«»()]/g, "").replace(/\s+/g, " ")))];
}

/** Word stems (first 5 letters) without file paths and code spans. */
export function stems(text: string): string[] {
  const plain = text.replace(/`[^`]*`/g, " ").toLowerCase();
  const words = normalizeLetters(plain).match(WORD_RE);
  return [...new Set((words ?? []).map((w) => w.slice(0, 5)).filter((w) => !STOP_STEMS.has(w)))];
}

/**
 * Average-linkage clustering by cosine of IDF-weighted stems; a shared cited rule
 * adds to the similarity. Deliberately strict: the retro agent merges what is
 * left by meaning, while a wrong group would look like evidence of a repeat.
 */
export function cluster(texts: string[], extra: RegExp | null = null, threshold = 0.18): number[][] {
  const bags = texts.map(stems);
  const refs = texts.map((t) => ruleRefs(t, extra));
  const df = new Map<string, number>();
  for (const bag of bags) for (const w of bag) df.set(w, (df.get(w) ?? 0) + 1);
  const weight = (w: string) => Math.log(1 + texts.length / df.get(w)!);
  const norm = bags.map((bag) => Math.sqrt(bag.reduce((s, w) => s + weight(w) ** 2, 0)) || 1);
  const sim = bags.map((a, i) =>
    bags.map((b, j) => {
      const other = new Set(b);
      const cos = a.reduce((s, w) => (other.has(w) ? s + weight(w) ** 2 : s), 0) / (norm[i]! * norm[j]!);
      return cos + (refs[i]!.some((r) => refs[j]!.includes(r)) ? 0.25 : 0);
    }),
  );
  const groups = texts.map((_, i) => [i]);
  for (;;) {
    let best = threshold;
    let pair: [number, number] | null = null;
    for (let a = 0; a < groups.length; a++)
      for (let b = a + 1; b < groups.length; b++) {
        let sum = 0;
        for (const i of groups[a]!) for (const j of groups[b]!) sum += sim[i]![j]!;
        const avg = sum / (groups[a]!.length * groups[b]!.length);
        if (avg >= best) ((best = avg), (pair = [a, b]));
      }
    if (!pair) return groups;
    groups[pair[0]] = [...groups[pair[0]]!, ...groups[pair[1]]!];
    groups.splice(pair[1], 1);
  }
}

export function renderFindings(findings: Finding[], info: { days: number; threads: number; decisions: number; rules?: RegExp | null }): string[] {
  const extra = info.rules ?? null;
  const prs = new Set(findings.map((f) => f.pr)).size;
  const groups = cluster(findings.map((f) => f.text), extra)
    .map((ids) => ids.map((i) => findings[i]!))
    .map((items) => ({ items, prs: new Set(items.map((f) => f.pr)).size }));
  const repeats = groups.filter((g) => g.prs >= 2).sort((a, b) => b.prs - a.prs);
  const singles = groups.filter((g) => g.prs < 2).flatMap((g) => g.items);
  const item = (f: Finding, n: number) => `- ${f.threadId} ${f.pr} ${f.date}: ${cut(f.text, n)}`;
  const lines = [
    `# Blocking findings from review threads (last ${info.days} d)`,
    `${info.threads} review threads, ${findings.length} blocking findings in ${prs} PRs; ${info.decisions} decision_needed (owner's choices, not listed).`,
    `Evidence for a proposal from here: {"threadId": "thr_…", "note": "quote of the finding"}.`,
    "",
    `## Repeats (similar findings in 2+ PRs): ${repeats.length} groups`,
  ];
  repeats.forEach((g, i) => {
    const rules = [...new Set(g.items.flatMap((f) => ruleRefs(f.text, extra)))];
    lines.push(`### R${i + 1}: ${g.prs} PRs${rules.length ? `, cites ${rules.join(", ")}` : ""}`, ...g.items.map((f) => item(f, 260)));
  });
  lines.push("", `## Single findings: ${singles.length} (grouping is by words; propose only when you find 2+ PRs with the same mistake by meaning)`, ...singles.map((f) => item(f, 130)), "");
  return lines;
}

// ---------------------------------------------------------------- fixes after merge

export type Unit = { id: string; sha: string; date: number; title: string; branch: string; key: string | null; files: string[] };
export type Fix = { fix: Unit; origin: Unit; shared: string[] };

/** `git log` arguments whose output parseUnits reads: one record per merged unit. */
export const LOG_ARGS = ["log", "--first-parent", "--diff-merges=first-parent", "--name-only", "--pretty=format:%x00%h%x01%cI%x01%s%x01%b%x01"];

export function parseUnits(out: string): Unit[] {
  return out
    .split("\0")
    .filter(Boolean)
    .map((record) => {
      const [sha = "", iso = "", subject = "", body = "", files = ""] = record.split("\x01");
      const merge = /^Merge pull request #(\d+) from [^/\s]+\/(\S+)/.exec(subject);
      const squash = /\(#(\d+)\)\s*$/.exec(subject);
      const title = merge ? body.trim().split("\n")[0] || subject : subject;
      return {
        id: merge ? `#${merge[1]}` : squash ? `#${squash[1]}` : sha,
        sha,
        date: Date.parse(iso),
        title,
        branch: merge?.[2] ?? "",
        key: /\b[A-Z]{2,}-\d+\b/.exec(title)?.[0] ?? null,
        files: files.split("\n").map((f) => f.trim()).filter(Boolean),
      };
    });
}

const FIX_BRANCH_RE = /(^|\/)(bug|fix|hotfix)[-_/]/i;
/** Files that many unrelated changes touch: sharing one says nothing. */
const NOISE_FILE_RE = /(^|\/)(package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|uv\.lock|CHANGELOG\.md|[\w.-]*budget[\w.-]*\.json)$|\/locales\/|\.(lock|png|jpe?g|snap|svg)$/i;

/**
 * A fix says so in its title or branch. A later PR of the same ticket alone does
 * not count: tasks are often split into several PRs on purpose.
 */
export function findFixes(units: Unit[], opts: { since: number; fixDays: number }): Fix[] {
  const touched = new Map<string, number>();
  for (const u of units) for (const f of u.files) touched.set(f, (touched.get(f) ?? 0) + 1);
  const hot = Math.max(6, Math.ceil(units.length * 0.08));
  const counts = (f: string) => !NOISE_FILE_RE.test(f) && touched.get(f)! <= hot;
  const out: Fix[] = [];
  for (const fix of units) {
    if (fix.date < opts.since || !(FIX_TITLE_RE.test(fix.title) || FIX_BRANCH_RE.test(fix.branch))) continue;
    const mine = new Set(fix.files.filter(counts));
    let best: Fix | null = null;
    // Prefer the same ticket, then the most shared files, then the latest merge.
    const rank = (x: Fix) => [x.origin.key !== null && x.origin.key === x.fix.key ? 1 : 0, x.shared.length, x.origin.date];
    for (const origin of units) {
      if (origin === fix || origin.date >= fix.date || fix.date - origin.date > opts.fixDays * 86_400_000) continue;
      const shared = origin.files.filter((f) => mine.has(f));
      if (!shared.length) continue;
      const candidate: Fix = { fix, origin, shared };
      if (!best || compare(rank(candidate), rank(best)) > 0) best = candidate;
    }
    if (best) out.push(best);
  }
  return out.sort((a, b) => b.fix.date - a.fix.date);
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

/** Files that needed 2+ fixes; files with the same set of fixes are one group. */
export function repeatedFiles(fixes: Fix[]): { files: string[]; fixes: Fix[] }[] {
  const byFile = new Map<string, Fix[]>();
  for (const x of fixes) for (const f of x.shared) byFile.set(f, [...(byFile.get(f) ?? []), x]);
  const groups = new Map<string, { files: string[]; fixes: Fix[] }>();
  for (const [file, list] of byFile) {
    if (list.length < 2) continue;
    const key = list.map((x) => x.fix.id).join();
    const g = groups.get(key) ?? { files: [], fixes: list };
    g.files.push(file);
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => b.fixes.length - a.fixes.length || b.files.length - a.files.length);
}

export function renderFixes(units: Unit[], fixes: Fix[], info: { days: number; fixDays: number; ref: string; prUrl: string | null }): string[] {
  const day = (t: number) => new Date(t).toISOString().slice(5, 10);
  const byFile = repeatedFiles(fixes).slice(0, 12);
  const byTitle = cluster(fixes.map((x) => x.fix.title.replace(/^[A-Z]{2,}-\d+[:,]?\s*/, "")))
    .filter((ids) => ids.length >= 2)
    .map((ids) => ids.map((i) => fixes[i]!.fix.id));
  const grouped = new Set([...byFile.flatMap((g) => g.fixes.map((x) => x.fix.id)), ...byTitle.flat()]);
  return [
    `# Fixes after merge (${info.ref}, fixes of the last ${info.days} d, within ${info.fixDays} d of the merge)`,
    `${units.length} merged units read, ${fixes.length} of them are fixes of files an earlier one changed. «single» ones share no file or wording with another fix.`,
    `Evidence for a proposal from here: {"ref": "<#N or sha>", "note": "what was fixed"}${info.prUrl ? `; PR: ${info.prUrl}<N>` : ""}. Read one: git show --stat <sha>.`,
    "",
    ...fixes.map((x) => `- ${x.fix.id} ${x.fix.sha} ${day(x.fix.date)} ${cut(x.fix.title, 110)} ← after ${x.origin.id} ${day(x.origin.date)} (${x.shared.length} shared)${grouped.has(x.fix.id) ? "" : " · single"}`),
    "",
    `## Files fixed 2+ times: ${byFile.length} groups`,
    ...byFile.map((g) => `- ${g.fixes.map((x) => x.fix.id).join(", ")}: ${g.files.slice(0, 4).join(", ")}${g.files.length > 4 ? ` (+${g.files.length - 4})` : ""}`),
    "",
    `## Fixes with similar titles: ${byTitle.length} groups`,
    ...byTitle.map((ids) => `- ${ids.join(", ")}`),
    "",
  ];
}
