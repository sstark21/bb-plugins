// The detection word lists work for English and Russian projects alike.
import { describe, expect, test } from "bun:test";
import { isReviewTitle, parseFindings, ruleRefs, rulePattern, stems } from "./sources";
import { FIX_TITLE_RE, RETRO_TITLE_RE, SIGNAL_RE } from "./words";

const log = (...lines: string[]) => ["── Assistant ─────", ...lines].join("\n");

describe("Russian", () => {
  test("review findings: kept, empty and closed", () => {
    const found = parseFindings(
      log(
        "- **blocking:** в `list.test.ts` нет случая фонового обновления по фокусу.",
        "**blocking:** нет. **decision_needed:** нет.",
        "- **blocking:** мутация не записывает ответ в кеш — **закрыт**.",
      ),
    );
    expect(found.blocking).toHaveLength(1);
    expect(found.blocking[0]).toStartWith("в `list.test.ts`");
  });
  test("signals, review titles, fixes and retro threads", () => {
    expect(SIGNAL_RE.test("тест снова упал")).toBe(true);
    expect(isReviewTitle("Ревью PR #3")).toBe(true);
    expect(FIX_TITLE_RE.test("FE-2: хвосты ревью карточки")).toBe(true);
    expect(RETRO_TITLE_RE.test("Ретро: app 2026-12-15")).toBe(true);
    expect(RETRO_TITLE_RE.test("Ретроспектива команды")).toBe(false);
    expect(ruleRefs("см. docs/dev.md, пункт 4")).toEqual(["docs/dev.md, пункт 4"]);
  });
  test("ё and е count as the same letter", () => {
    expect(stems("проверён")).toEqual(stems("проверен"));
  });
});

describe("English", () => {
  test("review findings: kept, empty and closed", () => {
    const found = parseFindings(
      log(
        "- **blocking:** the list test misses the background refresh case.",
        "**blocking:** none found in this round of review.",
        "- **blocking:** the mutation skips the cache write — **fixed**.",
      ),
    );
    expect(found.blocking).toHaveLength(1);
  });
  test("signals, review titles and retro threads", () => {
    expect(SIGNAL_RE.test("the build failed again")).toBe(true);
    expect(SIGNAL_RE.test("I will add the test")).toBe(false);
    expect(isReviewTitle("review: ABC-1 PR #418")).toBe(true);
    expect(isReviewTitle("reviewer tooling")).toBe(false);
    expect(RETRO_TITLE_RE.test("Retro: app 2026-12-15")).toBe(true);
    expect(RETRO_TITLE_RE.test("Retro game port")).toBe(false);
  });
});

test("rule names: cited paths, plus the user's own pattern", () => {
  const text = "breaks the acme-ui rule and docs/style.md section 2; see .cursor/rules/tests.mdc";
  expect(ruleRefs(text)).toEqual(["docs/style.md section 2", ".cursor/rules/tests.mdc"]);
  expect(ruleRefs(text, rulePattern("acme-[a-z]+"))).toContain("acme-ui");
  expect(rulePattern("  ")).toBeNull();
  expect(rulePattern("([")).toBeNull();
});
