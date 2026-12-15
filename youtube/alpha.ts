// Sources of insights ("alpha"). The overview page and the task generator read
// only this shape, so a new source is one more AlphaSource in server.ts.
import { takeawayHeadings, verdictHeadings } from "./strings";

export type SourceItem = {
  /** Stable for good: "<source>:<id>". Tasks are generated once per key. */
  key: string;
  source: string;
  title: string;
  at: number;
  /** Sub-path of the plugin page that shows the whole item. */
  page: string;
  url: string | null;
  markdown: string;
};

export type AlphaSource = { id: string; label: string; list(): Promise<SourceItem[]> };

export type Insight = { text: string; url: string | null };

const LINK = /\[([^\]\n]*)\]\(\s*(https:\/\/[^)\s]+)[^)\n]*\)/g;
const ITEM = /^(?:[-*]|\d{1,2}\.)\s+(.*)$/;

function plain(line: string): Insight {
  const url = [...line.matchAll(LINK)][0]?.[2] ?? null;
  const text = line
    // A link that is only a timecode adds nothing to the text of a feed line.
    .replace(/\[≈?\d{1,2}(?::\d{2}){1,2}\]\([^)]*\)/g, "")
    .replace(LINK, "$1")
    .replace(/\*\*|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return { text: text.length > 280 ? `${text.slice(0, 279)}…` : text, url };
}

/** List items under the first heading (or bold lead) that matches, up to the next heading. */
function section(lines: string[], head: RegExp): string[] {
  const from = lines.findIndex((l) => head.test(l));
  if (from < 0) return [];
  const inline = lines[from]!.replace(head, "").replace(/^[\s:*]+/, "");
  if (inline) return [inline];
  const out: string[] = [];
  for (const line of lines.slice(from + 1)) {
    if (/^#{1,4}\s/.test(line)) break;
    const item = ITEM.exec(line);
    if (item) out.push(item[1]!);
    else if (line.trim() && !out.length) return [line];
  }
  return out;
}

const either = (words: string[]) => words.join("|");
const TAKEAWAYS = new RegExp(`^#{2,3}\\s*(?:${either(takeawayHeadings)})`, "i");
const VERDICT = new RegExp(`^(?:#{1,4}\\s*(?:${either(verdictHeadings)})|\\*\\*(?:${either(verdictHeadings)})[.:]?\\*\\*|(?:${either(verdictHeadings)})[.:])`, "i");

/** The few lines worth showing in the feed. */
export function highlights(markdown: string, limit = 4): Insight[] {
  const lines = markdown.split("\n");
  let found = section(lines, TAKEAWAYS);
  if (!found.length) found = section(lines, VERDICT);
  if (!found.length) found = lines.flatMap((l) => ITEM.exec(l)?.[1] ?? []);
  if (!found.length) found = lines.filter((l) => l.trim() && !l.startsWith("#")).slice(0, 1);
  return found.slice(0, limit).map(plain).filter((i) => i.text);
}

/** A report's own first line, without markdown, as its name. */
export function firstLine(markdown: string, fallback: string): string {
  const line = markdown.split("\n").find((l) => l.trim());
  const text = line ? plain(line.replace(/^#{1,4}\s*/, "")).text.replace(/[.:]$/, "") : "";
  return !text ? fallback : text.length > 90 ? fallback : text;
}
