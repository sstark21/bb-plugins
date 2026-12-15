# Retro

Turns repeated mistakes in your bb threads into small instruction fixes that you approve one by one.

[README in Russian](README.ru.md)

![The Retro page: one proposed line for AGENTS.md with the reason, the two threads it came from, Apply and Reject](screenshots/retro-page.png)

## Install

```sh
bb plugin install 'git:https://github.com/sstark21/bb-plugins.git@^0.2.0' --subdirectory retro --tag-prefix retro/
```

Then open **Retro** in the sidebar, pick a project and press **Run retro**.

## What it does

- Starts one visible thread that reads the project's recent threads: what you corrected, where agents failed or got stopped, what review threads blocked, what had to be fixed after a merge.
- Gets back a few small edits: a line in `AGENTS.md`, `CLAUDE.md` or a skill, a pointer to the right file, a small check. Each card names the reason and the threads it came from.
- Applies nothing by itself. You press **Apply** or **Reject** on each card; a rejected edit is not offered again.
- For a file tracked by git, **Apply** commits to a `retro/<date>-<run>` branch in a separate worktree, and **Open PR** sends that branch for review. Your checkout stays as it is.
- For a file outside git, **Apply** edits it in place and keeps a backup for **Undo**.

A real run, on a demo project: two threads were asked for a price as a string, both agents formatted it by hand, and the user corrected both with the same sentence. The retro proposed one line for `AGENTS.md`:

> Format every price with `formatMoney` from `src/money.js`, even when a task names `toFixed` or another way.

## How it differs

- **Built-in bb:** no retrospective. A correction stays in the thread where you made it.
- **[Memory](https://getbb.app/marketplace/memory):** keeps memory for agents. Retro edits the files of your project, and you approve each edit and can review it in a PR.
- **[claude-reflect](https://github.com/BayramAnnakov/claude-reflect):** catches your corrections inside Claude Code sessions, and is the better choice if you work outside bb. Retro reads all bb threads of a project, whichever provider ran them, and looks for what repeated.

## Settings

Settings → Installed plugins → Retro, or `bb plugin config retro set <key> <value>`.

| Key | Default | Meaning |
| --- | --- | --- |
| `language` | `en` | `en`, `ru`: the page, the run prompt and the language of proposals. The sidebar title changes after you reload bb's window. |
| `runNotes` | empty | Appended to the prompt of every run, for example other instruction files to read. |
| `rulePattern` | empty | A regular expression for your rule names; review findings that name the same rule are grouped. |
| `commitSuffix` | empty | Added to commit subjects and PR titles; `{date}` becomes today's date. |
| `prBody` | empty | Your PR description template with `{items}`, `{run}`, `{date}`, `{days}`. |

The base branch of a repository is detected from `origin`; set another with `bb retro repo <path> --base <branch>`.

## What it reads, writes, and shows the agent

- **Reads:** titles and logs of the project's threads, including archived ones; the git history of the project; `~/.bb/retro-ledger/<project>.md` if you keep one. The retro thread also reads the project's instruction files.
- **Writes:** runs and proposals in `<bb data dir>/plugins/retro/`, with worktrees and backups next to them. After your click: the file named on the card, a commit on a retro branch, a push and a PR.
- **Where an edit may go:** the project's checkouts, `~/.bb`, `~/.claude` and folders you add on the page. Note that the last three apply to every project. Symlinks are followed to the real file, paths inside `.git` are refused, and git runs with hooks off.
- **The agent sees:** the `bb retro` command and the `retro-plugin` skill, whose short description is listed in every thread; the full text loads only when an agent uses it.
- **Network:** `git fetch` and `git push` to your `origin`, and `gh pr create` when you press **Open PR**. The retro thread runs on your agent provider and spends its quota like any thread.

### Read a card before you apply it

A retro reads thread logs, and a log can hold text from a web page or an issue that tries to steer the agent. That text could end up in a proposed edit. Read the whole card, above all when it targets `~/.claude`, `~/.bb`, or a file that runs code (the page warns about those).

**Apply**, **Undo**, **Open PR** and the folder list work only from the page: no `bb` command or plugin RPC method does them, so an agent cannot apply its own proposal by mistake or by one command. It is **not** a security boundary: bb gives plugins no proof of who sent a request, so a local process that forges browser headers gets through. Agents can start a run and reject a proposal with `bb retro`.

## Requirements

- bb 0.52 or later.
- The project must be checked out on the machine where the bb server runs.
- `git`. Applying to a tracked file needs an `origin` remote; **Open PR** needs [`gh`](https://cli.github.com) signed in to GitHub.
- Tested on macOS with Claude Code. On Linux the unit tests and the build pass; a full run there was not tried. Windows was not tried.

## Uninstall

```sh
bb plugin remove retro
```

This deletes the settings. bb 0.52 keeps the database, backups and retro worktrees in `<bb data dir>/plugins/retro/`, and a reinstall picks them up; delete that folder to erase them. Edits already applied to your files stay, and branches `retro/…` stay in your repositories.

## License

[MIT](LICENSE)
