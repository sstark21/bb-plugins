// The overview of all sources and the task candidates, both readable on a phone.
import { useState } from "react";
import { useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import type { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useLoad } from "./hooks";
import { useStrings } from "./lang";
import type { Strings } from "./strings";
import type { ownerInputs, OverviewData, PageConfig, rpcContract } from "./server";
import type { Task } from "./tasks";

const STATUSES: Task["status"][] = ["new", "taken", "rejected"];
const thousands = (s: Strings, n: number) => (n >= 1000 ? s.ui.thousands(Math.round(n / 1000)) : String(n));
/** Task estimates are already in thousands of tokens. */
const estimate = (s: Strings, tokensK: number) =>
  tokensK >= 1000 ? s.ui.millions((tokensK / 1000).toFixed(1).replace(".", s.decimal)) : s.ui.thousands(tokensK);
const day = (s: Strings, at: number) => new Date(at).toLocaleDateString(s.locale, { day: "numeric", month: "short" });
const hours = (s: Strings, n: number) => String(Math.round(n * 10) / 10).replace(".", s.decimal);
/** Task texts are shown as plain text: backticks of a command would only be noise. */
const shown = (text: string) => text.replace(/`/g, "");
const CARD = "rounded-lg border border-border bg-card p-3";
const MUTED = "text-xs text-muted-foreground";
const PATH = "youtube";

/** Owner-only actions go over HTTP routes, not rpc (see server.ts). */
async function ownerCall<K extends keyof typeof ownerInputs>(name: K, input: z.input<(typeof ownerInputs)[K]>): Promise<void> {
  const res = await fetch(`/api/v1/plugins/youtube/http/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
  const body = (await res.json().catch(() => null)) as { ok?: boolean; error?: unknown } | null;
  if (!body?.ok) throw new Error(typeof body?.error === "string" ? body.error : `HTTP ${res.status}`);
}

function useOpen() {
  const navigate = useBbNavigate();
  return (subPath: string) => navigate.toPluginPanel(PATH, subPath ? { subPath } : {});
}

function Stat({ label, value, hint, onClick }: { label: string; value: string; hint?: string; onClick?: () => void }) {
  return (
    <button type="button" disabled={!onClick} onClick={onClick} className={`${CARD} min-w-0 text-left enabled:hover:bg-muted/60`}>
      <span className={`block ${MUTED}`}>{label}</span>
      <span className="block text-lg font-semibold">{value}</span>
      {hint ? <span className={`block ${MUTED}`}>{hint}</span> : null}
    </button>
  );
}

const PERIODS = [1, 7, 30];
const FEED_STEP = 8;

function Numbers({ data }: { data: OverviewData }) {
  const s = useStrings();
  const u = s.ui;
  const open = useOpen();
  const { tasks, usage } = data;
  return (
    <>
      <section aria-label={u.sources} className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {data.sources.map((source) => (
          <Stat
            key={source.id}
            label={source.label}
            value={source.error ? "—" : u.newItems(source.fresh)}
            hint={source.error ? u.unavailable : `${u.total(source.total)}${source.lastAt ? ` · ${u.last(day(s, source.lastAt))}` : ""}`}
            onClick={() => open(source.id === "youtube" ? "v" : source.id)}
          />
        ))}
      </section>
      <section aria-label={u.tasksSection} className="grid grid-cols-3 gap-2">
        {STATUSES.map((status) => (
          <Stat key={status} label={u.status[status]} value={String(tasks.byStatus[status])} onClick={() => open("tasks")} />
        ))}
      </section>
      <div className={`${CARD} space-y-2 text-sm`}>
        <p>
          <span className="font-medium">{u.takenLine}</span> {tasks.taken.count ? u.takenEstimate(hours(s, tasks.taken.hours), estimate(s, tasks.taken.tokensK)) : u.nothingYet}
        </p>
        <p>
          <span className="font-medium">{u.spent}</span> {u.spentTokens(thousands(s, usage.summaries.total + usage.tasks.total))}
          <span className={`block ${MUTED}`}>
            {u.spentDetail(usage.summaries.runs, thousands(s, usage.summaries.total), usage.tasks.runs, thousands(s, usage.tasks.total))}
          </span>
        </p>
        {tasks.byProject.length ? (
          <table className="w-full text-left text-xs">
            <thead className="text-muted-foreground">
              <tr>
                <th className="font-normal">{u.project}</th>
                {STATUSES.map((status) => (
                  <th key={status} className="pl-2 text-right font-normal">{u.status[status]}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tasks.byProject.map((p) => (
                <tr key={p.project} className="border-t border-border">
                  <td className="py-1">{p.project}</td>
                  <td className="text-right">{p.new}</td>
                  <td className="text-right">{p.taken}</td>
                  <td className="text-right">{p.rejected}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </div>
    </>
  );
}

export function Overview({ config }: { config: PageConfig }) {
  const s = useStrings();
  const u = s.ui;
  const rpc = useRpc<typeof rpcContract>();
  const open = useOpen();
  const [days, setDays] = useState(7);
  const [source, setSource] = useState<string | null>(null);
  const [count, setCount] = useState(FEED_STEP);
  const { data, error } = useLoad(() => rpc.call("overview", { days }), `overview-${days}`);
  const feed = data?.feed.filter((item) => !source || item.source === source) ?? [];
  return (
    <div className="space-y-3">
      {config.projects.some((p) => p.selected) ? null : (
        <button type="button" onClick={() => open("tasks")} className={`${CARD} block w-full text-left hover:bg-muted/60`}>
          <span className="block text-sm font-medium">{u.setupTitle}</span>
          <span className={`block ${MUTED}`}>{u.setupText}</span>
        </button>
      )}
      <div className="flex flex-wrap items-center gap-1">
        {PERIODS.map((p) => (
          <Button key={p} size="sm" variant={p === days ? "secondary" : "ghost"} aria-pressed={p === days} onClick={() => setDays(p)}>
            {u.periods(p)}
          </Button>
        ))}
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {!data ? (
        <p className="text-sm text-muted-foreground">{u.loading}</p>
      ) : (
        <>
          <Numbers data={data} />
          <h2 className="pt-1 text-sm font-semibold">{u.fresh}</h2>
          {data.sources.length > 1 ? (
            <div className="flex flex-wrap gap-1">
              {[{ id: null, label: u.all }, ...data.sources].map((entry) => (
                <Button key={entry.label} size="sm" variant={source === entry.id ? "secondary" : "ghost"} aria-pressed={source === entry.id} onClick={() => setSource(entry.id)}>
                  {entry.label}
                </Button>
              ))}
            </div>
          ) : null}
          {!feed.length ? <p className="text-sm text-muted-foreground">{u.nothingNew}</p> : null}
          {feed.slice(0, count).map((item) => (
            <article key={item.key} className={`${CARD} space-y-1`}>
              <p className={MUTED}>{item.sourceLabel} · {day(s, item.at)}</p>
              <button type="button" onClick={() => open(item.page)} className="text-left text-sm font-medium break-words hover:underline">
                {item.title}
              </button>
              <ul className="list-disc space-y-1 pl-4 text-sm">
                {item.insights.map((insight, i) => (
                  <li key={i} className="break-words">
                    {insight.text}{" "}
                    {insight.url ? <a className="text-xs underline" href={insight.url} target="_blank" rel="noreferrer">{u.source}</a> : null}
                  </li>
                ))}
              </ul>
            </article>
          ))}
          {feed.length > count ? <Button size="sm" variant="ghost" onClick={() => setCount(count + FEED_STEP)}>{u.more}</Button> : null}
        </>
      )}
    </div>
  );
}

/** Which projects get tasks, and whether their rules may be sent to the model. */
function Setup({ config, onDone }: { config: PageConfig; onDone: () => void }) {
  const u = useStrings().ui;
  const [chosen, setChosen] = useState(() => new Set(config.projects.filter((p) => p.selected).map((p) => p.name)));
  const [shareRules, setShareRules] = useState(config.shareRules);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggle = (name: string) => setChosen((current) => (current.delete(name) ? new Set(current) : new Set(current.add(name))));
  const save = async () => {
    setBusy(true);
    try {
      await ownerCall("projects", { projects: [...chosen], shareRules });
      onDone();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`${CARD} space-y-3 text-sm`}>
      <div>
        <h2 className="font-semibold">{u.setupTitle}</h2>
        <p className={MUTED}>{u.setupText}</p>
      </div>
      <fieldset className="space-y-1">
        <legend className="font-medium">{u.setupProjects}</legend>
        {config.projects.length ? null : <p className={MUTED}>{u.noProjects}</p>}
        {config.projects.map((p) => {
          const bad = /[,=]/.test(p.name);
          return (
            <label key={p.name} className="flex items-center gap-2">
              <input type="checkbox" disabled={bad} checked={chosen.has(p.name)} onChange={() => toggle(p.name)} />
              <span className="min-w-0 break-words">{p.name}</span>
              {bad ? <span className={MUTED}>{u.badName}</span> : null}
            </label>
          );
        })}
      </fieldset>
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1" checked={shareRules} onChange={(e) => setShareRules(e.target.checked)} />
        <span>
          <span className="block">{u.shareRules}</span>
          <span className={`block ${MUTED}`}>{u.shareRulesHint}</span>
        </span>
      </label>
      {error ? <p role="alert" className="text-destructive">{error}</p> : null}
      <Button size="sm" disabled={busy} onClick={save}>{u.save}</Button>
    </div>
  );
}

function Card({ task, onDone }: { task: Task; onDone: () => void }) {
  const s = useStrings();
  const u = s.ui;
  const navigate = useBbNavigate();
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const act = async (call: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await call();
      setError(null);
      onDone();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className={`${CARD} space-y-2`} data-task={task.id}>
      <p className={MUTED}>{task.project} · {task.size} · {u.hoursShort(hours(s, task.hours))} · {u.tokensShort(estimate(s, task.tokensK))} · {u.value(task.value)}</p>
      <h3 className="text-sm font-medium break-words">{task.type}: {shown(task.title)}</h3>
      <p className="text-sm break-words">{shown(task.what)}</p>
      <p className="text-sm break-words"><span className="font-medium">{u.gives}</span> {shown(task.benefit)}</p>
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">{u.details}</summary>
        <div className="space-y-1 pt-1 break-words">
          <p>{u.risk(shown(task.risk))}</p>
          <p>{u.criterion(shown(task.done))}</p>
          {task.sources.map((source, i) => (
            <p key={i}>
              {source.url ? <a className="underline" href={source.url} target="_blank" rel="noreferrer">{source.label}</a> : source.label}
            </p>
          ))}
        </div>
      </details>
      {task.status === "rejected" ? <p className={MUTED}>{u.reason(task.reason ?? "")}</p> : null}
      {task.status === "taken" && task.decidedAt ? (
        <p className={MUTED}>
          {u.sent(day(s, task.decidedAt))}
          {task.threadId ? (
            <button type="button" className="ml-2 underline" onClick={() => navigate.toThread(task.threadId!)}>{u.openThread}</button>
          ) : null}
        </p>
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {task.status === "new" && reason === null ? (
        <div className="flex gap-2">
          <Button size="sm" disabled={busy} onClick={() => act(() => ownerCall("take", { id: task.id }))}>{u.take}</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setReason("")}>{u.reject}</Button>
        </div>
      ) : null}
      {task.status === "new" && reason !== null ? (
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim()) void act(() => ownerCall("reject", { id: task.id, reason: reason.trim() }));
          }}
        >
          <Input className="min-w-0 flex-1 basis-48" autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder={u.whyNot} aria-label={u.rejectReason} maxLength={300} />
          <Button size="sm" type="submit" disabled={busy || !reason.trim()}>{u.reject}</Button>
          <Button size="sm" type="button" variant="ghost" onClick={() => setReason(null)}>{u.cancel}</Button>
        </form>
      ) : null}
      {task.status === "rejected" ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => act(() => ownerCall("restore", { id: task.id }))}>{u.restore}</Button> : null}
    </li>
  );
}

export function Tasks({ config }: { config: PageConfig }) {
  const u = useStrings().ui;
  const rpc = useRpc<typeof rpcContract>();
  const [status, setStatus] = useState<Task["status"]>("new");
  const [project, setProject] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const { data, error, reload } = useLoad(() => rpc.call("tasks"), "tasks");
  if (!data) return <p className="text-sm text-muted-foreground">{error ?? u.loading}</p>;
  const chosen = config.projects.some((p) => p.selected);
  const inStatus = data.tasks.filter((t) => t.status === status);
  const projects = [...new Set(inStatus.map((t) => t.project))].sort();
  const current = project && projects.includes(project) ? project : null;
  const list = inStatus.filter((t) => !current || t.project === current);
  return (
    <div className="space-y-3">
      {!chosen || editing ? <Setup config={config} onDone={() => setEditing(false)} /> : null}
      <div className="flex flex-wrap gap-1">
        {STATUSES.map((s) => (
          <Button key={s} size="sm" variant={s === status ? "secondary" : "ghost"} aria-pressed={s === status} onClick={() => setStatus(s)}>
            {u.status[s]} {data.tasks.filter((t) => t.status === s).length}
          </Button>
        ))}
        {chosen ? (
          <Button size="sm" variant="ghost" className="ml-auto" aria-expanded={editing} onClick={() => setEditing(!editing)}>
            {u.editProjects}
          </Button>
        ) : null}
      </div>
      {projects.length > 1 ? (
        <div className="flex flex-wrap gap-1">
          {[null, ...projects].map((p) => (
            <Button key={p ?? "*"} size="sm" variant={p === current ? "secondary" : "ghost"} aria-pressed={p === current} onClick={() => setProject(p)}>
              {p ?? u.allProjects}
            </Button>
          ))}
        </div>
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {data.generating.length ? <p className={MUTED}>{u.generating(data.generating.length)}</p> : null}
      {data.failed.length ? <p className="text-xs text-destructive">{u.failedSources(data.failed.length, data.failed[0]!.error)}</p> : null}
      <p className={MUTED}>{u.sorted}</p>
      {list.length ? (
        <ul className="space-y-2">
          {list.map((t) => (
            <Card key={t.id} task={t} onDone={reload} />
          ))}
        </ul>
      ) : (
        <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">{u.empty}</p>
      )}
    </div>
  );
}
