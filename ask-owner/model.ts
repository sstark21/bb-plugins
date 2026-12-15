// Decisions the owner has to make: what an agent asks, what the owner answers,
// and the text the agent gets back. Pure, shared by server, page and tests.
import { z } from "zod";
import type { Strings } from "./strings";

export const questionSchema = z.object({
  question: z.string().trim().min(5).max(1500).describe("One decision, in the user's language. Self-contained: the owner may read it on a phone without the thread."),
  options: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(120).describe("Short option name"),
        detail: z.string().trim().max(400).optional().describe("Consequence or trade-off of this option"),
      }),
    )
    .min(2)
    .max(6),
  recommended: z.number().int().min(1).max(6).describe("1-based number of the option you recommend"),
  why: z.string().trim().max(600).optional().describe("Why you recommend it, one or two sentences"),
});
export type Question = z.infer<typeof questionSchema>;

export const askSchema = z.object({
  questions: z.array(questionSchema).min(1).max(6).describe("Independent decisions asked together; dependent ones go in a later call"),
  context: z.string().trim().max(1500).optional().describe("What the owner needs to know to decide, if the questions alone are not enough"),
});
export type Ask = z.infer<typeof askSchema>;

/** One answer per question: a chosen option (1-based) and/or the owner's own words. */
export const answerSchema = z.object({
  answers: z
    .array(z.object({ choice: z.number().int().min(1).max(6).nullable(), comment: z.string().trim().max(2000).default("") }))
    .min(1)
    .max(6),
});
export type Answer = z.infer<typeof answerSchema>;

export type Decision = {
  id: string;
  threadId: string;
  threadTitle: string;
  projectId: string | null;
  projectName: string;
  createdAt: number;
  /** "withdrawn": an agent took the question back; it is never the owner's answer. */
  status: "open" | "answered" | "cancelled" | "withdrawn";
  ask: Ask;
  answer: Answer | null;
  answeredAt: number | null;
  /** "cli" only on records of early versions: the CLI cannot answer. */
  via: "thread" | "page" | "cli" | null;
  withdrawn?: { by: string; reason: string; at: number };
  /** A thread card belongs to it: opened again after a plugin reload or a server restart. */
  card?: boolean;
  /** The asking thread was told that the question survived a reload. */
  notified?: boolean;
  /** How the agent waits: a live tool call, or a message into the thread. */
  delivery: "tool" | "message";
};

/** Checks an answer against the questions it answers. Returns an error text or null. */
export function validateAnswer(ask: Ask, a: Answer): string | null {
  if (a.answers.length !== ask.questions.length) return `expected ${ask.questions.length} answers, got ${a.answers.length}`;
  for (const [i, x] of a.answers.entries()) {
    const q = ask.questions[i]!;
    if (x.choice === null && !x.comment) return `question ${i + 1}: choose an option or write an answer`;
    if (x.choice !== null && x.choice > q.options.length) return `question ${i + 1}: option ${x.choice} does not exist`;
  }
  return null;
}

export function validateAsk(ask: Ask): string | null {
  for (const [i, q] of ask.questions.entries()) if (q.recommended > q.options.length) return `question ${i + 1}: recommended option ${q.recommended} does not exist`;
  return null;
}

/** The text the agent receives: one line per decision, the owner's words verbatim. */
export function answerText(t: Strings, ask: Ask, a: Answer): string {
  const lines = ask.questions.map((q, i) => {
    const x = a.answers[i]!;
    const head = ask.questions.length > 1 ? `${i + 1}. ${q.question.split("\n")[0]!.slice(0, 120)}\n   ` : "";
    const chosen = x.choice !== null ? `${t.chosen(x.choice, q.options[x.choice - 1]!.label)}${x.choice === q.recommended ? t.yourRecommendation : ""}` : t.ownWords;
    return `${head}${t.decision}${chosen}.${x.comment ? t.comment(x.comment) : ""}`;
  });
  return lines.join("\n");
}

/** Message for a thread whose tool call is gone (CLI ask, or plugin restarted). */
export function answerMessage(t: Strings, d: Decision, a: Answer): string {
  return `${t.answerHeader(d.id)}\n${answerText(t, d.ask, a)}`;
}

export function shortQuestion(ask: Ask): string {
  const first = ask.questions[0]!.question.replace(/\s+/g, " ");
  const more = ask.questions.length > 1 ? ` (+${ask.questions.length - 1})` : "";
  return `${first.length > 140 ? `${first.slice(0, 139)}…` : first}${more}`;
}
