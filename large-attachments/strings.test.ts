import { describe, expect, test } from "bun:test";
import { dictionaries, pickStrings } from "./strings";

describe("strings", () => {
  test("every language has the same keys", () => {
    expect(Object.keys(dictionaries.ru).sort()).toEqual(Object.keys(dictionaries.en).sort());
  });
  test("an explicit setting wins over the browser language", () => {
    expect(pickStrings("en", "ru-RU")).toBe(dictionaries.en);
    expect(pickStrings("ru", "en-US")).toBe(dictionaries.ru);
  });
  test("auto follows the browser and falls back to English", () => {
    expect(pickStrings("auto", "ru-RU")).toBe(dictionaries.ru);
    expect(pickStrings("auto", "de-DE")).toBe(dictionaries.en);
    expect(pickStrings(undefined, "")).toBe(dictionaries.en);
  });
  test("Russian plural forms", () => {
    expect(dictionaries.ru.inserted(2, "x")).toStartWith("2 файла ");
    expect(dictionaries.ru.inserted(5, "x")).toStartWith("5 файлов ");
    expect(dictionaries.ru.inserted(21, "x")).toStartWith("21 файл ");
  });
});
