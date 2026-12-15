import { afterAll, describe, expect, test } from "bun:test";
import { highlights } from "./alpha";
import { sourceLabel } from "./lib";
import { setLanguage, strings, t } from "./strings";

afterAll(() => setLanguage("en"));

/** Every key of the English dictionary exists in the Russian one with the same kind of value. */
function shape(value: unknown): unknown {
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shape(v)]).sort());
  return typeof value;
}

describe("strings", () => {
  test("both languages have the same keys", () => {
    expect(shape(strings("ru"))).toEqual(shape(strings("en")));
  });

  test("English is the default and an unknown language falls back to it", () => {
    expect(strings(undefined)).toBe(strings("en"));
    expect(strings("de")).toBe(strings("en"));
  });

  test("setting the language switches server texts", () => {
    setLanguage("ru");
    expect(t.queued).toBe("в очереди");
    expect(sourceLabel("auto", "en-orig")).toBe("автосубтитры (en-orig)");
    setLanguage("en");
    expect(sourceLabel("manual", "en")).toBe("manual subtitles (en)");
  });

  test("summaries stored in either language keep their takeaways in the feed", () => {
    for (const language of ["en", "ru"] as const) {
      const s = strings(language);
      const summary = `# T\n\n## ${s.takeaways}\n\n- first\n\n## ${s.mainPoints}\n\n- second`;
      expect(highlights(summary).map((i) => i.text)).toEqual(["first"]);
    }
    expect(highlights("**Вывод:** тихо.")[0]!.text).toBe("тихо.");
  });
});
