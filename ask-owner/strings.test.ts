import { describe, expect, test } from "bun:test";
import { answerMessage, answerSchema, answerText, askSchema, type Decision } from "./model";
import { dictionaries, pickStrings } from "./strings";

describe("strings", () => {
  test("every language has the same keys", () => {
    expect(Object.keys(dictionaries.ru).sort()).toEqual(Object.keys(dictionaries.en).sort());
  });

  test("English unless the setting says Russian", () => {
    expect(pickStrings("ru")).toBe(dictionaries.ru);
    expect(pickStrings("en")).toBe(dictionaries.en);
    expect(pickStrings(undefined)).toBe(dictionaries.en);
  });

  // Agents and other plugins' instructions quote these, so their wording is fixed.
  test("Russian answer texts", () => {
    const t = dictionaries.ru;
    const ask = askSchema.parse({ questions: [{ question: "Вопрос один?", options: [{ label: "да" }, { label: "нет" }], recommended: 1 }] });
    const answer = answerSchema.parse({ answers: [{ choice: 1, comment: "сейчас" }] });
    expect(answerText(t, ask, answer)).toBe("Решение владельца: вариант 1 «да» (твоя рекомендация). Комментарий: сейчас");
    expect(answerMessage(t, { id: "dec_1", ask } as Decision, answer)).toStartWith("[bb decisions] Ответ владельца на вопрос dec_1:\n");
  });
});
