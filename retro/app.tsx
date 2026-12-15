// bb-plugin-retro: the Retro page. One card per proposal with Apply and
// Reject; applied edits on a git branch get Open PR.
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { definePluginApp, useBbNavigate, useRpc, useSettings } from "@get-bb/plugin-sdk/app";
import { runsCode } from "./risk";
import type { Proposal, Run, ownerInputs, rpcContract } from "./server";
import { pickStrings, type Strings } from "./strings";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const POLL_MS = 10_000;
const BASE = "/api/v1/plugins/retro";
const HOME_RE = /^\/(Users|home)\/[^/]+/;
const short = (p: string) => p.replace(HOME_RE, "~");

// The sidebar title is fixed when the app registers, so the language is read once before that.
const loadedLanguage: unknown = await fetch(`${BASE}/settings`, { signal: AbortSignal.timeout(3_000) })
  .then((r) => r.json())
  .then((b: { values?: { language?: unknown } }) => b.values?.language)
  .catch(() => undefined);

function useStrings(): Strings {
  return pickStrings(useSettings().values?.language ?? loadedLanguage);
}

type Overview = { projects: { id: string; name: string; paths: string[] }[]; runs: Run[]; proposals: Proposal[]; roots: string[] };

/** Owner-only actions go over HTTP routes, not rpc (see server.ts). */
async function ownerCall<K extends keyof typeof ownerInputs>(name: K, input: Record<string, string>): Promise<void> {
  const res = await fetch(`${BASE}/http/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
  const body = (await res.json().catch(() => null)) as { ok?: boolean; error?: unknown } | null;
  if (!body?.ok) throw new Error(typeof body?.error === "string" ? body.error : `HTTP ${res.status}`);
}

function useOverview() {
  const rpc = useRpc<typeof rpcContract>();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      rpc.call("overview", null).then(
        (d) => (setData(d), setError(null)),
        (e) => setError(e instanceof Error ? e.message : String(e)),
      ),
    [rpc],
  );
  useEffect(() => {
    load();
    const id = setInterval(load, POLL_MS);
    return () => clearInterval(id);
  }, [load]);
  return { data, error, reload: load, rpc };
}

function Pill({ children, tone }: { children: ReactNode; tone?: string }) {
  return <span className={cn("rounded px-1.5 py-0.5 text-[11px] leading-none", tone ?? "bg-muted text-muted-foreground")}>{children}</span>;
}

function ProposalCard({ p, busy, onApply, onReject, onUndo }: { p: Proposal; busy: boolean; onApply(): void; onReject(reason: string | null): void; onUndo(): void }) {
  const t = useStrings();
  const nav = useBbNavigate();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  // What Apply would write is visible before the click.
  const [open, setOpen] = useState(p.status === "pending" || p.status === "failed");
  const tone =
    p.status === "applied"
      ? "border-emerald-500/40"
      : p.status === "rejected"
        ? "border-border opacity-70"
        : p.status === "failed" || p.error
          ? "border-red-500/50"
          : "border-border";
  return (
    <section className={cn("rounded-lg border bg-card p-4", tone)}>
      <div className="flex items-start justify-between gap-3">
        <button type="button" className="min-w-0 text-left" onClick={() => setOpen(!open)}>
          <div className="flex flex-wrap items-center gap-1.5">
            <Pill>{t.category[p.category] ?? p.category}</Pill>
            {p.status === "applied" ? <Pill tone="bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">{p.mode === "branch" ? t.inBranch(p.branch ?? "", p.commit ?? "") : t.applied}</Pill> : null}
            {p.status === "rejected" ? <Pill>{t.rejected(p.reason)}</Pill> : null}
          </div>
          <h3 className="mt-1.5 text-sm font-medium">{p.title}</h3>
          <div className="mt-0.5 truncate font-mono text-xs text-muted-foreground">{short(p.file)} · {p.op}</div>
        </button>
        {p.status === "pending" || p.status === "failed" ? (
          <div className="flex shrink-0 gap-2">
            <Button size="sm" disabled={busy} onClick={onApply}>
              {t.apply}
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setRejecting(!rejecting)}>
              {t.reject}
            </Button>
          </div>
        ) : p.status === "applied" ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={onUndo}>
            {t.undo}
          </Button>
        ) : null}
      </div>
      {rejecting ? (
        <div className="mt-3 flex gap-2">
          <input
            className="h-8 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 text-sm"
            placeholder={t.rejectReason}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && (onReject(reason || null), setRejecting(false))}
          />
          <Button size="sm" variant="destructive" disabled={busy} onClick={() => (onReject(reason || null), setRejecting(false))}>
            {t.reject}
          </Button>
        </div>
      ) : null}
      {(p.status === "pending" || p.status === "failed") && runsCode(p.file) ? <div className="mt-2 text-xs text-amber-700 dark:text-amber-400">{t.runsCode}</div> : null}
      {p.error ? <div className="mt-2 text-xs text-red-600 dark:text-red-400">{p.error}</div> : null}
      {open ? (
        <div className="mt-3 space-y-2 text-sm">
          <p className="whitespace-pre-wrap text-muted-foreground">{p.rationale}</p>
          {p.anchor ? (
            <div>
              <div className="text-xs text-muted-foreground">{p.op === "replace" ? t.replaces : t.after}:</div>
              <pre className={`overflow-x-auto whitespace-pre-wrap rounded bg-muted/60 p-2 text-xs${p.op === "replace" ? " line-through decoration-muted-foreground/40" : ""}`}>{p.anchor}</pre>
            </div>
          ) : null}
          <pre className="overflow-x-auto whitespace-pre-wrap rounded bg-emerald-500/10 p-2 text-xs">{p.text}</pre>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
            {p.evidence.map((e, i) => {
              const note = e.note ? <span className="text-muted-foreground"> — {e.note}</span> : null;
              if (e.threadId)
                return (
                  <button key={i} type="button" className="text-left text-primary hover:underline" onClick={() => nav.toThread(e.threadId!)} title={e.note}>
                    {[e.threadId, e.ref].filter(Boolean).join(" ")}
                    {note}
                  </button>
                );
              return (
                <span key={i} title={e.note}>
                  {e.ref?.startsWith("https://") ? (
                    <a href={e.ref} target="_blank" rel="noreferrer" className="text-primary hover:underline">{e.ref}</a>
                  ) : (
                    <span className="font-mono">{e.ref}</span>
                  )}
                  {note}
                </span>
              );
            })}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function RetroPage() {
  const t = useStrings();
  const { data, error, reload, rpc } = useOverview();
  const nav = useBbNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string>("");
  const [days, setDays] = useState(7);
  const [showDone, setShowDone] = useState(false);
  const [root, setRoot] = useState("");

  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setActionError(null);
    try {
      await fn();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
      void reload();
    }
  };

  const projects = data?.projects ?? [];
  useEffect(() => {
    if (!projectId && data) setProjectId(data.runs[0]?.projectId ?? projects[0]?.id ?? "");
  }, [data, projectId, projects]);

  const runs = useMemo(() => (data?.runs ?? []).filter((r) => r.projectId === projectId), [data, projectId]);
  const byRun = useMemo(() => {
    const m = new Map<string, Proposal[]>();
    for (const p of data?.proposals ?? []) if (p.projectId === projectId) m.set(p.runId, [...(m.get(p.runId) ?? []), p]);
    for (const list of m.values()) list.sort((a, b) => a.createdAt - b.createdAt);
    return m;
  }, [data, projectId]);

  return (
    <div className="mx-auto flex h-full w-full max-w-4xl flex-col gap-4 overflow-y-auto p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">{t.navTitle}</h1>
          <p className="text-sm text-muted-foreground">{t.subtitle}</p>
        </div>
        <div className="flex items-center gap-2">
          <select className="h-8 rounded-md border border-input bg-transparent px-2 text-sm" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <select className="h-8 rounded-md border border-input bg-transparent px-2 text-sm" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {[3, 7, 14, 30].map((d) => (
              <option key={d} value={d}>
                {t.daysOption(d)}
              </option>
            ))}
          </select>
          <Button size="sm" disabled={!projectId || busy !== null} onClick={() => act("run", () => rpc.call("startRun", { projectId, days }))}>
            {t.run}
          </Button>
        </div>
      </header>
      {error ? <div className="text-sm text-red-600">{error}</div> : null}
      {actionError ? <div className="rounded-md border border-red-500/40 bg-red-500/5 p-2 text-sm text-red-700 dark:text-red-300">{actionError}</div> : null}
      {!data ? <div className="text-sm text-muted-foreground">{t.loading}</div> : null}
      {data && runs.length === 0 ? <div className="text-sm text-muted-foreground">{t.neverRun}</div> : null}
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> {t.showDone}
      </label>
      {runs.map((r) => {
        const ps = byRun.get(r.id) ?? [];
        const pending = ps.filter((p) => p.status === "pending" || p.status === "failed").length;
        const visible = showDone ? ps : ps.filter((p) => p.status === "pending" || p.status === "failed");
        return (
          <div key={r.id} className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-1 text-sm">
              <div>
                <span className="font-medium">{new Date(r.createdAt).toLocaleString(t.locale, { dateStyle: "short", timeStyle: "short" })}</span>
                <span className="text-muted-foreground"> · {t.runSummary(r.days, pending, ps.length)}</span>
                {r.threadId ? (
                  <button type="button" className="ml-2 text-primary hover:underline" onClick={() => nav.toThread(r.threadId!)}>
                    {t.retroThread}
                  </button>
                ) : null}
              </div>
              <div className="flex gap-2">
                {r.branches.map((b) =>
                  b.prUrl ? (
                    <a key={b.repo} className="text-primary hover:underline" href={b.prUrl} target="_blank" rel="noreferrer">
                      PR {short(b.repo)}
                    </a>
                  ) : (
                    <Button key={b.repo} size="sm" variant="outline" disabled={busy !== null} onClick={() => act(`pr:${r.id}`, () => ownerCall("pr", { runId: r.id, repo: b.repo }))}>
                      {t.openPr(short(b.repo), b.base)}
                    </Button>
                  ),
                )}
              </div>
            </div>
            {ps.length === 0 ? <div className="text-xs text-muted-foreground">{t.stillReading}</div> : null}
            {visible.map((p) => (
              <ProposalCard
                key={p.id}
                p={p}
                busy={busy !== null}
                onApply={() => act(p.id, () => ownerCall("apply", { id: p.id }))}
                onReject={(reason) => act(p.id, () => rpc.call("reject", { id: p.id, reason }))}
                onUndo={() => act(p.id, () => ownerCall("undo", { id: p.id }))}
              />
            ))}
          </div>
        );
      })}
      {data ? (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">{t.folders(data.roots.length)}</summary>
          <div className="mt-2 space-y-1">
            {data.roots.map((r) => (
              <div key={r} className="flex items-center gap-2">
                <span className="font-mono">{short(r)}</span>
                <button type="button" className="text-primary hover:underline" disabled={busy !== null} onClick={() => act("roots", () => ownerCall("roots", { remove: r }))}>
                  {t.remove}
                </button>
              </div>
            ))}
            <div className="flex gap-2">
              <input className="h-8 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 text-sm" placeholder={t.folderPlaceholder} value={root} onChange={(e) => setRoot(e.target.value)} />
              <Button size="sm" variant="outline" disabled={busy !== null || !root.trim()} onClick={() => act("roots", async () => (await ownerCall("roots", { add: root.trim() }), setRoot("")))}>
                {t.add}
              </Button>
            </div>
          </div>
        </details>
      ) : null}
    </div>
  );
}

function useRetroBadge() {
  const t = useStrings();
  const { data } = useOverview();
  const n = data?.proposals.filter((p) => p.status === "pending").length ?? 0;
  if (!n) return null;
  return { text: String(n), tone: "neutral" as const, label: t.badge(n) };
}

/** Clock glyph (lucide "clock"); bb has no built-in clock icon. */
function RetroClockIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="10" />
      <path d="M12 6v6l4 2" />
    </svg>
  );
}

export default definePluginApp((app) => {
  app.experimental_icons.register({ name: "retro/clock", component: RetroClockIcon });
  app.slots.navPanel({
    id: "retro",
    title: pickStrings(loadedLanguage).navTitle,
    icon: "retro/clock",
    path: "retro",
    component: RetroPage,
    experimental_useBadge: useRetroBadge,
  });
});
