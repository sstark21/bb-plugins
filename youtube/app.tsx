// The YouTube page: the overview of all sources, the videos with a reader, the
// task candidates and, where the hub plugin runs, the X reports. The reader
// draws slides itself: their bytes come over RPC.
import { useEffect, useState, type FormEvent } from "react";
import { definePluginApp, Markdown, useBbNavigate, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { clock, watchUrl } from "./lib";
import { useLoad } from "./hooks";
import { LangContext, useStrings } from "./lang";
import { Overview, Tasks } from "./panels";
import { strings } from "./strings";
import { splitSlides } from "./view";
import type { PageConfig, rpcContract, VideoItem } from "./server";

const PATH = "youtube";
/** Sub-paths of the tabs; all shorter than a video id, so they never clash. */
const TABS = [
  { path: "", key: "overview" },
  { path: "v", key: "videos" },
  { path: "tasks", key: "tasks" },
  { path: "x", key: "x" },
] as const;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const tokens = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

function JobLine({ video }: { video: VideoItem }) {
  const s = useStrings().ui;
  const job = video.job;
  if (!job || job.state === "done") return null;
  if (job.state === "error") return <p className="text-xs text-destructive">{s.errorLine(job.error ?? "")}</p>;
  return <p className="text-xs text-muted-foreground">{job.stage}…</p>;
}

const facts = (v: VideoItem) => [v.channel, v.uploadDate, v.duration ? clock(v.duration) : ""].filter(Boolean).join(" · ");

function AddForm({ onAdded }: { onAdded: (id: string) => void }) {
  const s = useStrings().ui;
  const rpc = useRpc<typeof rpcContract>();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!url.trim() || busy) return;
    setBusy(true);
    try {
      const { id } = await rpc.call("add", { url: url.trim(), kind: "summary" });
      setUrl("");
      setError(null);
      onAdded(id);
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="space-y-1">
      <div className="flex gap-2">
        <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={s.linkPlaceholder} aria-label={s.linkPlaceholder} inputMode="url" />
        <Button type="submit" disabled={busy || !url.trim()}>{s.summarize}</Button>
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </form>
  );
}

function List({ onOpen }: { onOpen: (id: string) => void }) {
  const s = useStrings().ui;
  const rpc = useRpc<typeof rpcContract>();
  const { data, error } = useLoad(() => rpc.call("list"), "list");
  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!data) return <p className="text-sm text-muted-foreground">{s.loading}</p>;
  if (!data.videos.length) return <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">{s.emptyVideos}</p>;
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
      {data.videos.map((v) => (
        <li key={v.id}>
          <button type="button" onClick={() => onOpen(v.id)} className="flex w-full gap-3 p-3 text-left hover:bg-muted/60">
            <img src={`https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`} alt="" loading="lazy" className="h-14 w-24 shrink-0 rounded object-cover" />
            <span className="min-w-0 flex-1">
              <span className="line-clamp-2 text-sm font-medium">{v.title}</span>
              <span className="block text-xs text-muted-foreground">{facts(v)}</span>
              <span className="block text-xs text-muted-foreground">
                {v.summary ? s.hasSummary(tokens(v.summary.usage.total)) : v.source ? s.transcriptOnly : ""}
              </span>
              <JobLine video={v} />
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Slide({ id, n, alt }: { id: string; n: string; alt: string }) {
  const s = useStrings().ui;
  const rpc = useRpc<typeof rpcContract>();
  const [src, setSrc] = useState<string | null | undefined>(undefined);
  const [tick, setTick] = useState(0);
  // A redone summary may reuse a frame number for another picture.
  useRealtime("changed", () => setTick((t) => t + 1));
  useEffect(() => {
    rpc.call("slide", { id, n }).then(
      (r) => setSrc(r.dataUrl),
      () => setSrc(null),
    );
  }, [id, n, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  if (src === null) return <p className="text-xs text-muted-foreground">{s.slideMissing(alt)}</p>;
  if (src === undefined) return <div className="aspect-video w-full rounded-lg bg-muted" />;
  return <img src={src} alt={alt} className="w-full rounded-lg border border-border" />;
}

function Summary({ id, content }: { id: string; content: string }) {
  return (
    <div className="space-y-3">
      {splitSlides(content).map((part, i) =>
        part.type === "text" ? (
          <Markdown key={i} content={part.text} />
        ) : (
          <Slide key={`${i}-${part.n}`} id={id} n={part.n} alt={part.alt} />
        ),
      )}
    </div>
  );
}

function Video({ id, onBack }: { id: string; onBack: () => void }) {
  const s = useStrings().ui;
  const rpc = useRpc<typeof rpcContract>();
  const { data, error, reload } = useLoad(() => rpc.call("video", { id }), id);
  const [tab, setTab] = useState<"summary" | "transcript">("summary");
  const [failure, setFailure] = useState<string | null>(null);
  const ask = (force: boolean) => {
    rpc.call("add", { url: id, kind: "summary", force }).then(reload, (e) => setFailure(message(e)));
  };
  const video = data?.video ?? null;
  const busy = video?.job?.state === "queued" || video?.job?.state === "running";
  return (
    <div className="space-y-3">
      <Button variant="ghost" size="sm" onClick={onBack}>{s.allVideos}</Button>
      {error || failure ? <p className="text-sm text-destructive">{error ?? failure}</p> : null}
      {!data ? <p className="text-sm text-muted-foreground">{s.loading}</p> : !video ? <p className="text-sm text-muted-foreground">{s.notCached}</p> : (
        <>
          <header className="space-y-1">
            <h2 className="text-base font-semibold">{video.title}</h2>
            <p className="text-xs text-muted-foreground">
              {facts(video) ? `${facts(video)} · ` : ""}<a className="underline" href={watchUrl(id)} target="_blank" rel="noreferrer">{s.openOnYouTube}</a>
            </p>
            {video.source ? <p className="text-xs text-muted-foreground">{s.textFrom(video.source)}</p> : null}
            {video.summary ? (
              <p className="text-xs text-muted-foreground">
                {s.summaryFacts(video.summary.usage.model, tokens(video.summary.usage.total), tokens(video.summary.usage.input + video.summary.usage.cacheWrite), tokens(video.summary.usage.cacheRead), tokens(video.summary.usage.output))}
              </p>
            ) : null}
            <JobLine video={video} />
          </header>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant={tab === "summary" ? "secondary" : "ghost"} onClick={() => setTab("summary")}>{s.summaryTab}</Button>
            <Button size="sm" variant={tab === "transcript" ? "secondary" : "ghost"} onClick={() => setTab("transcript")} disabled={!data.transcript}>{s.transcriptTab}</Button>
          </div>
          {tab === "transcript" && data.transcript ? (
            <Markdown content={data.transcript} />
          ) : data.summary ? (
            <Summary id={id} content={data.summary} />
          ) : busy ? null : (
            <Button size="sm" onClick={() => ask(false)}>{s.makeSummary}</Button>
          )}
        </>
      )}
    </div>
  );
}

function XFeed() {
  const strings = useStrings();
  const s = strings.ui;
  const rpc = useRpc<typeof rpcContract>();
  const { data, error } = useLoad(() => rpc.call("xReports"), "x");
  const [open, setOpen] = useState<string | null>(null);
  if (error ?? data?.error) return <p className="text-sm text-destructive">{error ?? data?.error}</p>;
  if (!data) return <p className="text-sm text-muted-foreground">{s.loading}</p>;
  if (!data.reports.length) return <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">{s.noReports}</p>;
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
      {data.reports.map((r) => (
        <li key={r.id}>
          <button type="button" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)} className="flex w-full items-baseline justify-between gap-2 p-3 text-left text-sm hover:bg-muted/60">
            <span className="font-medium">{r.project}</span>
            <span className="text-xs text-muted-foreground">{new Date(r.at).toLocaleDateString(strings.locale, { day: "numeric", month: "long" })}</span>
          </button>
          {open === r.id ? <div className="overflow-x-auto px-3 pb-3"><Markdown content={r.markdown} /></div> : null}
        </li>
      ))}
    </ul>
  );
}

function Content({ subPath, config }: { subPath: string; config: PageConfig }) {
  const s = useStrings().ui;
  const navigate = useBbNavigate();
  const id = /^[A-Za-z0-9_-]{11}$/.test(subPath) ? subPath : null;
  const open = (next: string) => navigate.toPluginPanel(PATH, next ? { subPath: next } : {});
  const tabs = TABS.filter((t) => t.key !== "x" || config.hub);
  const tab = tabs.some((t) => t.path === subPath) ? subPath : "";
  if (id) return <Video key={id} id={id} onBack={() => open("v")} />;
  return (
    <>
      <nav className="flex flex-wrap gap-1">
        {tabs.map((t) => (
          <Button key={t.path} size="sm" variant={t.path === tab ? "secondary" : "ghost"} aria-current={t.path === tab ? "page" : undefined} onClick={() => open(t.path)}>
            {s.tabs[t.key]}
          </Button>
        ))}
      </nav>
      {tab === "x" ? (
        <XFeed />
      ) : tab === "tasks" ? (
        <Tasks config={config} />
      ) : tab === "v" ? (
        <>
          <AddForm onAdded={open} />
          <List onOpen={open} />
        </>
      ) : (
        <>
          <AddForm onAdded={open} />
          <Overview config={config} />
        </>
      )}
    </>
  );
}

function Page({ subPath }: { subPath: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const { data, error } = useLoad(() => rpc.call("config"), "config");
  const language = strings(data?.language);
  return (
    <LangContext.Provider value={language}>
      <div className="h-full min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto box-border w-full max-w-3xl space-y-4 px-4 py-4 md:px-5">
          {data ? <Content subPath={subPath} config={data} /> : <p className="text-sm text-muted-foreground">{error ?? language.ui.loading}</p>}
        </div>
      </div>
    </LangContext.Provider>
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({ id: PATH, title: "YouTube", icon: "Play", path: PATH, component: Page });
});
