// Every user-facing string of the UI. English is the default; "auto" follows the browser language.

const en = {
  uploading: (name: string, percent: number) => `Uploading ${name} to the bb server: ${percent}%`,
  uploaded: (name: string) => `${name} uploaded, path inserted`,
  uploadFailed: (name: string, reason: string) => `${name}: upload failed: ${reason}`,
  notFound: (name: string, size: string) =>
    `${name} (${size}) is over the attachment limit and was not found on the bb server's disk. Paste its path by hand.`,
  overCap: (name: string, size: string, cap: string) =>
    `${name} (${size}) was not found on the bb server's disk and is over the ${cap} upload cap.`,
  insertFailed: (paths: string) => `Could not insert the path into the composer: ${paths}`,
  inserted: (count: number, limit: string) =>
    count === 1
      ? `File over ${limit}: inserted its path instead of attaching it`
      : `${count} files over ${limit}: inserted their paths instead of attaching them`,
  failed: (reason: string) => `Large file: ${reason}`,
  megabytes: (value: string) => `${value} MB`,
};

export type Strings = typeof en;

const ruPlural = new Intl.PluralRules("ru");

const ru: Strings = {
  uploading: (name, percent) => `Загружаю ${name} на сервер bb: ${percent}%`,
  uploaded: (name) => `${name} загружен, путь вставлен`,
  uploadFailed: (name, reason) => `${name}: загрузка не удалась: ${reason}`,
  notFound: (name, size) => `${name} (${size}) больше лимита вложений, и файл не найден на диске сервера bb. Вставьте путь вручную.`,
  overCap: (name, size, cap) => `${name} (${size}) не найден на диске сервера bb и больше потолка загрузки ${cap}.`,
  insertFailed: (paths) => `Не удалось вставить путь в поле ввода: ${paths}`,
  inserted: (count, limit) => {
    if (count === 1) return `Файл больше ${limit}: вставлен путь вместо вложения`;
    const form = ruPlural.select(count);
    const noun = form === "one" ? "файл" : form === "few" ? "файла" : "файлов";
    return `${count} ${noun} больше ${limit}: вставлены пути вместо вложений`;
  },
  failed: (reason) => `Большой файл: ${reason}`,
  megabytes: (value) => `${value} МБ`,
};

export const dictionaries = { en, ru };
export type Language = "auto" | keyof typeof dictionaries;

export function pickStrings(setting: unknown, browserLanguage: string): Strings {
  if (setting === "en" || setting === "ru") return dictionaries[setting];
  return browserLanguage.toLowerCase().startsWith("ru") ? ru : en;
}
