// Every string the plugin shows to the owner or sends to an agent, in the language
// of the `language` setting. English is the default.

const en = {
  // tool, as the agent reads it
  toolDescription:
    "Ask the owner (the human who runs bb) for a decision only they can make: choose between options, approve an irreversible or external action, set a priority. Shows a card in this thread and on the Decisions page and sends a push. Your turn ends; the owner's answer arrives as this tool's result.",
  rule: [
    "A decision only the owner can make (a choice between options, permission for an irreversible or external action, a priority, a matter of taste): ask it with the ask_owner tool, not as a question in your reply.",
    "Find facts yourself. In ask_owner give 2–6 options, the number of the recommended one and why; the question must make sense without the thread, because it is read on a phone. Ask independent questions in one call and dependent ones in a later call, after the answer. Write the question in the language the owner writes in.",
    "Your turn ends after the call; the owner's answer arrives as the tool result, then continue.",
  ].join(" "),
  toolPending: "Waiting for the owner's decision",
  toolCompleted: "The owner decided",

  // server
  cardTitle: "Owner decision",
  notCounted: "not counted: the answer did not come from the owner's interface",
  pushTitle: (threadTitle: string) => `Decision needed: ${threadTitle}`,
  ownerOnly: "only the owner answers: in the thread card or on the Decisions page",
  reloadNotice: (id: string) =>
    `[bb decisions] ${id}: the plugin was reloaded, the question stayed open and its card is back. Do not decide for the owner. The answer will arrive as a message; calling ask_owner again with the same questions rejoins this one and returns the answer as its result.`,
  reloading: (id: string) =>
    `The Ask Owner plugin is reloading. Question ${id} stayed open, the answer will arrive as a message. Do not ask again and do not decide for the owner.`,
  unanswered: "The owner did not answer: the card was closed or it expired. Do not decide for them; in your report, list what still waits for their decision.",
  unansweredNotice: (id: string) => `[bb decisions] ${id}: the owner did not answer, the card was closed or it expired. Do not decide for them.`,

  // what the agent gets back
  decision: "Owner's decision: ",
  chosen: (n: number, label: string) => `option ${n} "${label}"`,
  yourRecommendation: " (your recommendation)",
  ownWords: "their own answer",
  comment: (text: string) => ` Comment: ${text}`,
  answerHeader: (id: string) => `[bb decisions] The owner answered question ${id}:`,
  withdrawn: (by: string, reason: string) => `Question withdrawn by agent ${by}: ${reason}\nThis is not a decision or an approval by the owner.`,

  // CLI
  cliRecommended: "← recommended",
  cliWhy: "why: ",
  cliAnswer: (via: string) => `answer (${via}): `,
  cliWithdrawn: (by: string, reason: string) => `withdrawn by agent ${by}: ${reason}`,
  cliAsked: (id: string) => `Asked ${id}. The owner's answer will arrive in this thread as a message starting with "[bb decisions]". End your turn now.`,

  // thread card and page
  locale: "en-US",
  recommended: "recommended",
  why: "Why I recommend it: ",
  ownAnswer: "Your own answer",
  optionalComment: "Comment (optional)",
  answer: "Answer",
  notNow: "Not now",
  cardHeader: (id: string) => `Owner decision · ${id} · the same question is on the Decisions page`,
  pageTitle: "Decisions",
  pageSubtitle: "agents' questions from every thread · the answer goes back to the thread",
  nothingWaits: "No thread is waiting for a decision.",
  recent: "Recent",
  answeredAt: (time: string) => `answered ${time}`,
  withdrawnShort: "withdrawn by the agent",
  closedShort: "closed without an answer",
  badge: (n: number) => `Decisions: ${n} waiting`,
};

export type Strings = typeof en;

const ru: Strings = {
  toolDescription:
    "Ask the owner (the human who runs bb) for a decision only they can make: choose between options, approve an irreversible or external action, set a priority. Shows a card in this thread and on the «Решения» page and sends a push. Your turn ends; the owner's answer arrives as this tool's result.",
  rule: [
    "Решение, которое может принять только владелец (выбор между вариантами, разрешение на необратимое или внешнее действие, приоритет, вкус), задавай инструментом ask_owner, а не вопросом в тексте ответа.",
    "Факты ищи сам. В ask_owner — 2–6 вариантов, номер рекомендуемого и почему; вопрос понятен без треда, его читают с телефона. Независимые вопросы — одним вызовом, зависимые — следующим, после ответа.",
    "После вызова ход закончится; ответ владельца придёт результатом инструмента, тогда продолжай.",
  ].join(" "),
  toolPending: "Жду решения владельца",
  toolCompleted: "Владелец решил",

  cardTitle: "Решение владельца",
  notCounted: "не засчитано: ответ пришёл не из интерфейса владельца",
  pushTitle: (threadTitle) => `Нужно решение: ${threadTitle}`,
  ownerOnly: "only the owner answers: in the thread card or on the «Решения» page",
  reloadNotice: (id) =>
    `[bb decisions] ${id}: плагин перезагружался, вопрос остался открытым, карточка открыта снова. Не решай за владельца. Ответ придёт сообщением; повторный вызов ask_owner с теми же вопросами присоединится к этому вопросу и вернёт ответ результатом.`,
  reloading: (id) => `Плагин «Решения» перезагружается. Вопрос ${id} остался открытым, ответ придёт сообщением. Не переспрашивай и не решай за владельца.`,
  unanswered: "Владелец не ответил: карточку закрыли или истёк срок. Не решай за него; в итоге перечисли, что ждёт его решения.",
  unansweredNotice: (id) => `[bb decisions] ${id}: владелец не ответил, карточку закрыли или истёк срок. Не решай за него.`,

  decision: "Решение владельца: ",
  chosen: (n, label) => `вариант ${n} «${label}»`,
  yourRecommendation: " (твоя рекомендация)",
  ownWords: "свой ответ",
  comment: (text) => ` Комментарий: ${text}`,
  answerHeader: (id) => `[bb decisions] Ответ владельца на вопрос ${id}:`,
  withdrawn: (by, reason) => `Вопрос отозван агентом ${by}: ${reason}\nЭто не решение и не одобрение владельца.`,

  cliRecommended: "← рекомендация",
  cliWhy: "почему: ",
  cliAnswer: (via) => `ответ (${via}): `,
  cliWithdrawn: (by, reason) => `отозвана агентом ${by}: ${reason}`,
  cliAsked: (id) => `Asked ${id}. The owner's answer will arrive in this thread as a message «[bb decisions] Ответ владельца…». End your turn now.`,

  locale: "ru-RU",
  recommended: "рекомендую",
  why: "Почему рекомендую: ",
  ownAnswer: "Свой ответ",
  optionalComment: "Комментарий (необязательно)",
  answer: "Ответить",
  notNow: "Не сейчас",
  cardHeader: (id) => `Решение владельца · ${id} · тот же вопрос есть на странице «Решения»`,
  pageTitle: "Решения",
  pageSubtitle: "вопросы агентов из всех тредов · ответ уходит в тред",
  nothingWaits: "Решений не ждёт ни один тред.",
  recent: "Недавние",
  answeredAt: (time) => `ответ ${time}`,
  withdrawnShort: "отозвана агентом",
  closedShort: "закрыт без ответа",
  badge: (n) => `Решения: ждут ${n}`,
};

export const dictionaries = { en, ru };

export function pickStrings(language: unknown): Strings {
  return language === "ru" ? ru : en;
}
