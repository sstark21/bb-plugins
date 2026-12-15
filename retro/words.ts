// Words that mark a problem in a thread log, a review finding or a commit title,
// in English and Russian. Detection only: they do not depend on the `language`
// setting, because one project's threads often mix both.

/** Assistant lines worth showing in the digest. */
export const SIGNAL_RE =
  /(blocking:|decision_needed:|review\s*(round\s*)?\d|round\s*\d|failed|failing|failure|\berror\b|again|reverted|revert|rework|--no-verify|conflict|rebase|stopped manually|interrupted|limit reached|rate limit|not found|cannot|can't|no access|permission denied|by hand|manually|ревью\s*\d|круг\s*\d|не\s+прош|упал|упала|падает|ошибк|снова|опять|переделыва|переделал|откат|конфликт|остановлен|лимит|не нашёл|не нашел|не могу|нет доступа|вручную)/i;

/**
 * «- **blocking:** text», «blocking (note): text», «1. `blocking:` text».
 * A summary sentence or a table row does not match.
 */
export const FINDING_RE = /^\s*(?:[-*•]\s+|\d+[.)]\s+)?(?:\*\*)?\s*`?(blocking|decision_needed)(?:\s*\([^)]*\))?`?\s*:(.*)$/i;
/** The finding says there is nothing to find. */
export const EMPTY_RE = /^(none\b|no\b|nothing\b|not found|0\b|нет\b|нет[.,;]|нет$|отсутству|не найден)/i;
/** The finding was closed since. */
export const CLOSED_RE = /(^|[:—.|]\s*)(\*\*)?(closed|fixed|resolved|закрыт[оаы]?|исправлен[оаы]?|снят[оаы]?)(\*\*)?\s*([.,;|]|$)/i;

export const REVIEW_TITLE_RE = /^\s*(review|ревью)(?![\p{L}])/iu;
/** Threads the plugin itself started; their logs are not a source. */
export const RETRO_TITLE_RE = /^(Retro|Ретро):/;

export const FIX_TITLE_RE = /(?<![\p{L}])(fix(es|ed)?|hotfix|bug ?fix|revert|regression|follow-?ups?|leftovers?|исправ\p{L}*|почин\p{L}*|хвост\p{L}*|регресс\p{L}*|добор\p{L}*)(?![\p{L}])/iu;

/** Rule documents a finding may cite by path, with an optional section number. */
export const RULE_RE = /\.clinerules\/[\w.-]+|\.cursor\/rules\/[\w./-]+|docs\/[\w./-]+\.md(?:[^.\n]{0,25}?(?:section|§|п(?:\.|ункт[а-я]*))\s*\d+)?/gi;

/** Word stems (first 5 letters) that say nothing about what the mistake was. */
export const STOP_STEMS = new Set(
  "block decis neede котор тольк этого этому этот чтобы когда после перед может нужно будет также стоит сейча вмест потом поэто если есть этом того тогда больш через котро пока ещё еще даже без для при над под или они она оно его ему них тест that this with from when then does have into than frontend src views vue".split(" "),
);

export const WORD_RE = /[a-zа-яіїєґ]{3,}/g;
/** Spelling variants that should compare equal. */
export const normalizeLetters = (s: string) => s.replace(/ё/g, "е");
