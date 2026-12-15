import { describe, expect, test } from "bun:test";
import { answerMessage, answerSchema, answerText, askSchema, shortQuestion, validateAnswer, validateAsk, type Decision } from "./model";
import { dictionaries } from "./strings";

const t = dictionaries.en;
const ask = askSchema.parse({
  questions: [
    { question: "Which release first?", options: [{ label: "B then D" }, { label: "D then B" }], recommended: 1, why: "B saves the most" },
    { question: "Git for the drafts?", options: [{ label: "local git init" }, { label: "no git" }], recommended: 1 },
  ],
});

describe("ask", () => {
  test("a recommendation must point at an option", () => {
    expect(validateAsk(ask)).toBeNull();
    expect(validateAsk(askSchema.parse({ questions: [{ question: "Which?", options: [{ label: "a" }, { label: "b" }], recommended: 3 }] }))).toMatch(/does not exist/);
  });
  test("between 2 and 6 options", () => {
    expect(() => askSchema.parse({ questions: [{ question: "Which?", options: [{ label: "a" }], recommended: 1 }] })).toThrow();
  });
});

describe("answer", () => {
  test("one answer per question, an option or own words", () => {
    expect(validateAnswer(ask, answerSchema.parse({ answers: [{ choice: 1 }, { choice: null, comment: "init and commit" }] }))).toBeNull();
    expect(validateAnswer(ask, answerSchema.parse({ answers: [{ choice: 1 }] }))).toMatch(/expected 2/);
    expect(validateAnswer(ask, answerSchema.parse({ answers: [{ choice: 1 }, { choice: null }] }))).toMatch(/choose an option/);
    expect(validateAnswer(ask, answerSchema.parse({ answers: [{ choice: 1 }, { choice: 5 }] }))).toMatch(/does not exist/);
  });
  test("the agent gets the chosen label, the recommendation mark and the comment", () => {
    const text = answerText(t, ask, answerSchema.parse({ answers: [{ choice: 1 }, { choice: 2, comment: "not yet" }] }));
    expect(text).toContain('option 1 "B then D" (your recommendation)');
    expect(text).toContain('option 2 "no git". Comment: not yet');
    expect(text.split("\n")[0]).toMatch(/^1\. Which release first\?/);
  });
  test("a message answer names the decision", () => {
    const d = { id: "dec_1", ask } as Decision;
    expect(answerMessage(t, d, answerSchema.parse({ answers: [{ choice: 1 }, { choice: 1 }] }))).toStartWith("[bb decisions] The owner answered question dec_1:");
  });
  test("short question shows how many more", () => expect(shortQuestion(ask)).toBe("Which release first? (+1)"));
});
