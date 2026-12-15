---
name: retro-plugin
description: "Retrospective over a project's bb threads (plugin retro, `bb retro`): repeated agent mistakes and manual routine become small edits to instructions, checks and pointers, approved one by one. Use when you are started as a retro run, when the user asks for a retro, a look through past threads or what to improve in the instructions, and when the user asks to apply, reject or open a PR for a proposed edit (RU: ретро, разбор тредов, что улучшить в инструкциях, примени правку)."
---

The plugin stores runs and proposals. You propose; the user applies, with the cards on the Retro page. Full command list: `bb retro --help`.

## A retro run

You are the retro thread: the run id, the project and the window in days are in your first message. You propose edits and leave the files as they are.

1. Judge every line you are about to propose as text an agent reads: one change, short, says what to do. If a skill for writing agent instructions is installed (for example `writing-for-agents`), load it first and use it.
2. Read what is already decided or waiting: `bb retro history --project <id>`. Skip anything that is there, including the same idea in other words; a rejection reason tells you what the user does not want.
3. Only if `~/.bb/retro-ledger/<project name>.md` exists: follow the instructions in that file. Add applied proposals it lacks (`bb retro list --project <id> --status applied`), check every entry whose check date is today or earlier, give each a verdict (helped, did not help, noise), propose a rollback or a stronger check for "did not help", and report the verdicts separately.
4. Collect the sources:
   - the digest: `bb retro digest --project <id> --days <N> > "$BB_THREAD_STORAGE/digest.md"`. Per thread: the user's messages (`USER`), messages from other threads, bb notices, assistant lines with signal words (`~`), the final answer;
   - earlier retro reports, if you can find any: a candidate from an old report that shows up again is already a repeat;
   - if the `bb health` command exists: `bb health summary --days <N>`. A number that grew is a candidate, and the number is its evidence.
5. Sort every thread of the digest into `$BB_THREAD_STORAGE/triage.md`, one line per thread: `thr_… — <what went wrong, or "clean"> — <repeat label, or "single">`. Look for:
   - the same agent mistake (the same review finding, the same failing check, the same rule bypassed);
   - rework after review of one kind;
   - a correction the user gave more than once ("again", "I told you");
   - a manual step the user or an orchestrator repeats by hand (copying paths, the same commands, the same prompts).
   Kinds of finding: navigation (the agent searched long for a file or a fact → a pointer), automatic check (a linter, type, test or hook can catch it; first look for an existing one that is not wired up), review standard, instruction that is redundant or stale, skill that did not fire or fired for nothing, expensive repeated calls, missing access (logs, service, browser).
   A **repeat** is one label on two or more threads. This step is done when triage.md has as many lines as the digest has threads. With fewer than three repeats, widen the window (`--days 14`, then 30) and extend triage.md.
   For each repeat, open the full log of one or two threads (the command is in the digest header), read it in parts and find where the problem shows. Read review comments in the issue tracker (when its tools are connected) and on the PR (`gh pr view <n> --comments`) when a repeat cannot be proven without them.
6. Read the instructions you aim at: the project's `AGENTS.md` or `CLAUDE.md`, `.clinerules/`, `.cursor/rules/`, `docs/`, project skills, the user's global instructions, and any file the run prompt names. An edit that is already there in substance is not a finding; a rule that exists and is broken anyway needs a check or a stronger pointer.
7. Write 3–7 **edits**, the most serious first. Each is one change:
   - one line in an instruction file or a skill;
   - a pointer to the file that holds the answer (`details: docs/x.md, section "Y"`);
   - a small check (hook, script, linter rule) when the mistake is mechanical; it beats a line of text.
   Match the language and style of the neighbouring lines.
8. Save a JSON array to `$BB_THREAD_STORAGE/proposals.json` (format below) and submit it: `bb retro propose --run <run-id> --file "$BB_THREAD_STORAGE/proposals.json"`. Fix what validation refuses (anchor not found, duplicate) and submit only those again. Take back your own wrong proposal with `bb retro withdraw <id>`; `reject` records the user's decision and is remembered.
9. Answer the user: a link to triage.md, the list of edits (title, file, one line of why, threads as `@thread:<id>`), and that they are applied on the Retro page. Separately, what you saw and did not propose (a single case, something that needs a task rather than an edit).

### Proposal format

```json
{
  "title": "What changes, short, in the language the run prompt names",
  "category": "navigation | check | standards | instructions | skill | tooling | access | automation",
  "rationale": "What repeated, how often, what the edit changes",
  "evidence": [{ "threadId": "thr_…", "note": "where it shows" }],
  "file": "/absolute/path or ~/…",
  "op": "append | insert_after | replace | create",
  "anchor": "exact text that occurs once in the file (insert_after and replace)",
  "text": "the new line or lines",
  "subject": "English commit subject, 60 characters at most (for files in git)"
}
```

- `insert_after` puts `text` on its own line after the line where `anchor` ends. Copy the anchor from the file, a whole line long.
- Allowed files: the project's checkouts, `~/.bb`, `~/.claude` and the folders in `bb retro roots`. A symlink is replaced by the path it leads to.
- A file in git becomes a commit on a retro branch and then a PR. A file outside git, or excluded from it, is edited in place with a backup.

## What only the user does

- Apply, Undo, Open PR and the list of allowed folders are buttons on the Retro page. Asked to apply or to open a PR, name the card and that page.
- Reject on the user's word about that edit: `bb retro reject <id> --reason "<their reason>"`.
- Edits to files in git collect as commits on the branch `retro/<date>-<run>` (the plugin's worktree). Set a repository's base branch with `bb retro repo <path> --base <branch>`. Text that names a local-only file (listed in `.git/info/exclude`) does not get committed.

## Starting and scheduling

- By hand: `bb retro run --project <id> [--days 7]` or the button on the page. One visible thread in the project's checkout, no worktree, no builds.
- At the end of your own session: `bb retro run --project <id> --here` returns a run id without a new thread; then do the steps of "A retro run" here, starting with your own session.
- A retro of one thread (the user named it, or "retro this session"): the same `--here`, with the digest limited to it (`--thread <id>`; children: `bb thread list --parent-thread <id>`). No repeat is needed: a finding with a place in the log is a candidate, and the window stays as it is.
- On a schedule: a bb automation that runs `bb retro run --project <id> --days 7`, only with the user's consent; it spends the provider subscription.
