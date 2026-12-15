// One download at a time: it keeps the YouTube request rate low and whisper
// does not fight itself for the CPU. The queue lives in memory; after a reload
// the finished stages are on disk and the rest is asked for again.

import { t } from "./strings";

export type JobKind = "transcript" | "summary";

export type Job = {
  id: string;
  kind: JobKind;
  state: "queued" | "running" | "done" | "error";
  stage: string;
  error: string | null;
  cached: boolean;
  at: number;
};

export class Jobs {
  private readonly jobs = new Map<string, Job>();
  private readonly done = new Map<string, Promise<void>>();
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly changed: () => void) {}

  get(id: string): Job | null {
    return this.jobs.get(id) ?? null;
  }

  list(): Job[] {
    return [...this.jobs.values()].sort((a, b) => b.at - a.at);
  }

  /** A video that already waits or runs keeps its job; a summary request upgrades a queued transcript. */
  add(id: string, kind: JobKind, work: (job: Job, stage: (text: string) => void) => Promise<void>): Job {
    const current = this.jobs.get(id);
    if (current && (current.state === "queued" || current.state === "running") && (current.kind === kind || kind === "transcript")) return current;
    const job: Job = { id, kind, state: "queued", stage: t.queued, error: null, cached: false, at: Date.now() };
    this.jobs.set(id, job);
    const stage = (text: string) => {
      job.stage = text;
      this.changed();
    };
    const next = this.queue.then(async () => {
      // A later request for the same video replaced this queued job.
      if (this.jobs.get(id) !== job) return;
      job.state = "running";
      stage(t.starting);
      try {
        await work(job, stage);
        job.state = "done";
        stage(t.done);
      } catch (cause) {
        job.state = "error";
        job.error = cause instanceof Error ? cause.message : String(cause);
        stage(t.failed);
      }
    });
    this.queue = next.catch(() => undefined);
    this.done.set(id, this.queue);
    this.changed();
    return job;
  }

  /** Waits for the video's job, at most `ms`; returns it in whatever state it is then. */
  async wait(id: string, ms: number, signal?: AbortSignal): Promise<Job | null> {
    const promise = this.done.get(id);
    if (promise) {
      let timer: NodeJS.Timeout | undefined;
      let abort: (() => void) | undefined;
      await Promise.race([
        promise,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, ms);
          abort = () => resolve();
          signal?.addEventListener("abort", abort, { once: true });
        }),
      ]);
      clearTimeout(timer);
      if (abort) signal?.removeEventListener("abort", abort);
    }
    return this.get(id);
  }
}
