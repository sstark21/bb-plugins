import { describe, expect, test } from "bun:test";
import { cluster, findFixes, isReviewTitle, parseFindings, parseUnits, prKey, renderFindings, repeatedFiles, type Finding, type Unit } from "./sources";

const log = (...lines: string[]) => ["── User ──────", "Review the PR", "- blocking: the prompt is not a finding", "── Assistant ─────", ...lines].join("\n");

describe("parseFindings", () => {
  test("takes blocking findings in the formats reviewers use", () => {
    const found = parseFindings(
      log(
        "- **blocking:** `list.test.ts` has no case for the background refresh on focus.",
        "**blocking:** `CorrectionModal.vue:119` does not check the payments option.",
        "- `blocking:` the test that the language tick can be cleared is gone.",
        "**blocking (not about code):** GitHub reports dirty, the merge ref is built on an old base.",
        "- **decision_needed:** whether the status belongs to the regular build.",
      ),
    );
    expect(found.blocking).toHaveLength(4);
    expect(found.blocking[2]).toStartWith("the test that");
    expect(found.decisions).toBe(1);
  });
  test("drops empty labels, closed findings, headings, summaries and table rows", () => {
    const found = parseFindings(
      log(
        "**blocking:** none. **decision_needed:** none.",
        "**decision_needed:**",
        "### Previous blocking (round 2)",
        "- **blocking, background refresh test:** closed.",
        "- **blocking about the `payments` option.** The warning now shows only with the option.",
        "- **blocking:** the mutation does not write the PATCH answer to the cache — **closed**.",
        "| blocking: the practice tab | **Closed.** |",
        "**Verdict: needs changes.** One `blocking:` finding: wrong sum caption.",
      ),
    );
    expect(found).toEqual({ blocking: [], decisions: 0 });
  });
  test("joins a short headline with the lines below and counts a quoted report once", () => {
    const text = ["- **blocking:** old failure code.", "  The payment went through and the window shows a failure."];
    expect(parseFindings(log(...text, "", ...text)).blocking).toEqual(["old failure code. The payment went through and the window shows a failure."]);
  });
});

test("review threads are recognized and keyed by PR", () => {
  expect(isReviewTitle("review: ABC-437 PR #418")).toBe(true);
  expect(isReviewTitle("reviewer tooling")).toBe(false);
  expect(prKey("review: ABC-433 PR #410 delta 78d79bdb", "thr_a")).toBe("#410");
  expect(prKey("review: ABC-433", "thr_a")).toBe("ABC-433");
  expect(prKey("review: the branch", "thr_a")).toBe("thr_a");
});

const REFRESH = [
  "the new service types tab has no test for background refresh: nothing holds the `onFailedRequest` branch. Rule docs/frontend.md section 3 requires that test in the same PR.",
  "`list.test.ts` misses the case of a background refresh on focus. docs/frontend.md section 3 requires it for screens that load data.",
];
const OTHER = "the profile heading sits 5 px higher than on the other screens, in both themes.";

test("cluster puts the same mistake together and leaves the rest alone", () => {
  expect(cluster([...REFRESH, OTHER])).toEqual([[0, 1], [2]]);
});

test("a repeat needs two PRs: rounds of one PR are one occurrence", () => {
  const finding = (pr: string, text: string): Finding => ({ threadId: "thr_a", pr, date: "12-09", text });
  const info = { days: 7, threads: 2, decisions: 0 };
  expect(renderFindings([finding("#1", REFRESH[0]!), finding("#1", REFRESH[1]!)], info).join("\n")).toContain("Repeats (similar findings in 2+ PRs): 0 groups");
  expect(renderFindings([finding("#1", REFRESH[0]!), finding("#2", REFRESH[1]!)], info).join("\n")).toContain("### R1: 2 PRs, cites docs/frontend.md section 3");
});

describe("fixes after merge", () => {
  const record = (sha: string, day: number, subject: string, body: string, files: string[]) =>
    `\0${sha}\x012026-12-${String(day).padStart(2, "0")}T10:00:00Z\x01${subject}\x01${body}\x01\n${files.join("\n")}\n`;
  const units = parseUnits(
    [
      record("aaaaaaa", 14, "Merge pull request #4 from org/bb/bug-fe-9-x", "FE-9: the card shows the outcome", ["src/card.vue"]),
      record("bbbbbbb", 13, "Merge pull request #3 from org/bb/feature-fe-2", "FE-2: follow-ups of the card review", ["src/card.vue", "src/locales/en.json"]),
      record("ccccccc", 12, "FE-2: second planned part (#2)", "", ["src/card.vue"]),
      record("ddddddd", 2, "fix: an old fix", "", ["src/card.vue"]),
      record("eeeeeee", 1, "FE-1: the card", "", ["src/card.vue", "src/locales/en.json"]),
    ].join(""),
  );
  const since = Date.parse("2026-12-07T00:00:00Z");

  test("parseUnits reads merge and squash subjects", () => {
    expect(units[0]).toMatchObject({ id: "#4", branch: "bb/bug-fe-9-x", title: "FE-9: the card shows the outcome", key: "FE-9", files: ["src/card.vue"] });
    expect(units[2]!.id).toBe("#2");
    expect(units[3]!.id).toBe("ddddddd");
  });
  test("a fix is named by its title or branch and follows a recent merge of the same file", () => {
    const fixes = findFixes(units, { since, fixDays: 7 });
    expect(fixes.map((x: { fix: Unit; origin: Unit }) => `${x.fix.id}<${x.origin.id}`)).toEqual(["#4<#3", "#3<#2"]);
    expect(fixes[1]!.shared).toEqual(["src/card.vue"]);
    expect(repeatedFiles(fixes)).toMatchObject([{ files: ["src/card.vue"] }]);
  });
});
