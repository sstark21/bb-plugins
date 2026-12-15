// Every string the plugin shows to the user or puts into a retro run, in the
// language of the `language` setting. English is the default. What the `bb retro`
// commands print for agents stays English.

export type RunInfo = { id: string; projectName: string; projectId: string; paths: string; days: number };

const en = {
  ownerOnly: "only the owner does this, on the Retro page; agents only propose (bb retro propose)",
  ownerAddsRoot: "the owner adds one on the Retro page",
  threadTitle: (project: string, date: string) => `Retro: ${project} ${date}`,
  runPrompt: (r: RunInfo) =>
    [
      "This is a retro run of the retro plugin. Load the skill `retro-plugin` and follow its section \"A retro run\" from start to end.",
      "",
      `- run: \`${r.id}\``,
      `- project: ${r.projectName} (\`${r.projectId}\`), path: ${r.paths}`,
      `- window: the last ${r.days} days`,
      "- language of proposal titles and rationales: English",
      "",
      "Do not edit files yourself. Only propose edits with `bb retro propose`; the user applies them.",
    ].join("\n"),

  // page
  locale: "en-US",
  navTitle: "Retro",
  subtitle: "Repeated mistakes and routine from your threads become small edits. You apply or reject each one.",
  run: "Run retro",
  daysOption: (days: number) => `${days} days`,
  loading: "Loading…",
  neverRun: "No retro has run for this project yet. «Run retro» starts a thread that reads recent threads and proposes edits here.",
  showDone: "show applied and rejected",
  runSummary: (days: number, pending: number, total: number) => `${days} days · ${pending} of ${total} wait for you`,
  retroThread: "retro thread",
  openPr: (repo: string, base: string) => `Open PR in ${repo} → ${base}`,
  stillReading: "The thread is still reading logs; proposals will show up here.",
  folders: (count: number) => `Folders edits may touch (besides the project, ~/.bb and ~/.claude): ${count}`,
  folderPlaceholder: "~/work/folder",
  add: "Add",
  remove: "remove",
  apply: "Apply",
  reject: "Reject",
  undo: "Undo",
  rejectReason: "Why (optional, the next retro takes it into account)",
  inBranch: (branch: string, commit: string) => `on branch ${branch} · ${commit}`,
  applied: "applied",
  rejected: (reason: string | null) => `rejected${reason ? `: ${reason}` : ""}`,
  replaces: "Replaces",
  after: "After",
  runsCode: "This file can run code. Read the text before you apply it.",
  badge: (n: number) => `Retro: ${n} ${n === 1 ? "edit waits" : "edits wait"} for you`,
  category: {
    navigation: "navigation",
    check: "check",
    standards: "review standard",
    instructions: "instructions",
    skill: "skill",
    tooling: "tooling",
    access: "access",
    automation: "automation",
  } as Record<string, string>,
};

export type Strings = typeof en;

const ru: Strings = {
  ownerOnly: "only the owner does this, on the «Ретро» page; agents only propose (bb retro propose)",
  ownerAddsRoot: "the owner adds one on the «Ретро» page",
  threadTitle: (project, date) => `Ретро: ${project} ${date}`,
  runPrompt: (r) =>
    [
      "Это ретро-прогон плагина retro. Вызови скилл `retro-plugin` и выполни раздел «A retro run» целиком.",
      "",
      `- run: \`${r.id}\``,
      `- проект: ${r.projectName} (\`${r.projectId}\`), путь: ${r.paths}`,
      `- окно: последние ${r.days} дн.`,
      "- язык заголовков и обоснований правок: русский",
      "",
      "Ничего не меняй в файлах сам. Правки только предлагай через `bb retro propose`; применяет их пользователь.",
    ].join("\n"),

  locale: "ru-RU",
  navTitle: "Ретро",
  subtitle: "Повторяющиеся ошибки и рутина из тредов → маленькие правки. Каждую применяете или отклоняете сами.",
  run: "Запустить ретро",
  daysOption: (days) => `${days} дн.`,
  loading: "Загрузка…",
  neverRun: "Для этого проекта ретро ещё не запускали.",
  showDone: "показывать применённые и отклонённые",
  runSummary: (days, pending, total) => `${days} дн. · ждут решения ${pending} из ${total}`,
  retroThread: "тред ретро",
  openPr: (repo, base) => `Открыть PR в ${repo} → ${base}`,
  stillReading: "Тред ещё разбирает логи — предложения появятся здесь.",
  folders: (count) => `Папки, где можно править (кроме проекта, ~/.bb и ~/.claude): ${count}`,
  folderPlaceholder: "~/work/папка",
  add: "Добавить",
  remove: "убрать",
  apply: "Применить",
  reject: "Отклонить",
  undo: "Отменить",
  rejectReason: "Почему (необязательно, ретро это учтёт)",
  inBranch: (branch, commit) => `в ветке ${branch} · ${commit}`,
  applied: "применено",
  rejected: (reason) => `отклонено${reason ? `: ${reason}` : ""}`,
  replaces: "Заменить",
  after: "После",
  runsCode: "Этот файл может выполнять код. Прочитайте текст до того, как применять.",
  badge: (n) => {
    const m10 = n % 10;
    const m100 = n % 100;
    const word = m10 === 1 && m100 !== 11 ? "правка ждёт" : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? "правки ждут" : "правок ждут";
    return `Ретро: ${n} ${word} решения`;
  },
  category: {
    navigation: "навигация",
    check: "проверка",
    standards: "стандарт ревью",
    instructions: "инструкции",
    skill: "скилл",
    tooling: "инструменты",
    access: "доступ",
    automation: "автоматизация",
  },
};

export const dictionaries = { en, ru };

export function pickStrings(language: unknown): Strings {
  return language === "ru" ? ru : en;
}
