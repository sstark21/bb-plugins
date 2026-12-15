// X reports come from the hub plugin: the hub's own daily X search (`monitor-x`)
// and reports a Grok Bot routine sends by itself (`report`). This plugin only
// reads them; queries and schedules stay in `bb hub` and in Grok.
import { z } from "zod";
import { safeReport } from "./lib";

export const hubState = z.object({
  tasks: z.array(z.object({ id: z.string(), project: z.string(), kind: z.string(), status: z.string(), result: z.string().nullish(), created_at: z.number() })),
});

export const xReportSchema = z.object({ id: z.string(), project: z.string(), at: z.number(), markdown: z.string() });
export type XReport = z.infer<typeof xReportSchema>;

export function xReports(state: z.infer<typeof hubState>, limit = 30): XReport[] {
  return state.tasks
    .filter((t) => (t.kind === "monitor-x" || t.kind === "report") && t.status === "done" && t.result)
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, limit)
    .map((t) => ({ id: t.id, project: t.project, at: t.created_at, markdown: safeReport(t.result!.slice(0, 20_000)) }));
}
