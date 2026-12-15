// The numbers of the overview page: what every source brought in the period,
// the tasks made of it and the tokens spent on processing.
import { highlights, type AlphaSource, type Insight, type SourceItem } from "./alpha";
import type { Task } from "./tasks";

export type FeedItem = { key: string; source: string; sourceLabel: string; title: string; at: number; page: string; insights: Insight[] };
export type Spend = { runs: number; total: number; usd: number };

export type Overview = {
  days: number;
  sources: { id: string; label: string; total: number; fresh: number; lastAt: number | null; error: string | null }[];
  feed: FeedItem[];
  tasks: {
    byStatus: Record<Task["status"], number>;
    byProject: { project: string; new: number; taken: number; rejected: number }[];
    taken: { count: number; hours: number; tokensK: number };
  };
  usage: { summaries: Spend; tasks: Spend };
};

const FEED_LIMIT = 30;

export function taskTotals(tasks: Task[]): Overview["tasks"] {
  const byStatus = { new: 0, taken: 0, rejected: 0 };
  const projects = new Map<string, Overview["tasks"]["byProject"][number]>();
  const taken = { count: 0, hours: 0, tokensK: 0 };
  for (const task of tasks) {
    byStatus[task.status]++;
    const row = projects.get(task.project) ?? { project: task.project, new: 0, taken: 0, rejected: 0 };
    row[task.status]++;
    projects.set(task.project, row);
    if (task.status === "taken") {
      taken.count++;
      taken.hours += task.hours;
      taken.tokensK += task.tokensK;
    }
  }
  return { byStatus, byProject: [...projects.values()].sort((a, b) => b.new + b.taken - a.new - a.taken), taken };
}

/** usage.jsonl has one line per model run; lines without a kind are summaries. */
export function spend(usageLog: string, since: number): Overview["usage"] {
  const out = { summaries: { runs: 0, total: 0, usd: 0 }, tasks: { runs: 0, total: 0, usd: 0 } };
  for (const line of usageLog.split("\n")) {
    let row: { at?: number; kind?: string; total?: number; usd?: number };
    try {
      row = JSON.parse(line) as typeof row;
    } catch {
      continue;
    }
    if (!row.at || row.at < since) continue;
    const to = row.kind === "tasks" ? out.tasks : out.summaries;
    to.runs++;
    to.total += row.total ?? 0;
    to.usd += row.usd ?? 0;
  }
  return out;
}

export async function collect(sources: AlphaSource[], days: number, now: number): Promise<Pick<Overview, "days" | "sources" | "feed">> {
  const since = now - days * 86_400_000;
  const lists = await Promise.all(
    sources.map(async (source) => {
      try {
        return { source, items: await source.list(), error: null };
      } catch (cause) {
        return { source, items: [] as SourceItem[], error: cause instanceof Error ? cause.message : String(cause) };
      }
    }),
  );
  const feed = lists
    .flatMap(({ source, items }) => items.filter((i) => i.at >= since).map((item) => ({ source, item })))
    .sort((a, b) => b.item.at - a.item.at)
    .slice(0, FEED_LIMIT)
    .map(({ source, item }) => ({ key: item.key, source: source.id, sourceLabel: source.label, title: item.title, at: item.at, page: item.page, insights: highlights(item.markdown) }));
  return {
    days,
    sources: lists.map(({ source, items, error }) => ({
      id: source.id,
      label: source.label,
      total: items.length,
      fresh: items.filter((i) => i.at >= since).length,
      lastAt: items.length ? Math.max(...items.map((i) => i.at)) : null,
      error,
    })),
    feed,
  };
}
