# Ask Owner

Agents bring you only real decisions, each with options and a recommendation, and you answer them from the thread or one queue.

[README in Russian](README.ru.md)

![A question card in a bb thread: two questions with options, the recommended one preselected](screenshots/question-card.png)

## Install

```sh
bb plugin install 'git:https://github.com/sstark21/bb-plugins.git@^0.2.0' --subdirectory ask-owner --tag-prefix ask-owner/
```

## What it does

- Gives agents an `ask_owner` tool: 1–6 questions, 2–6 options each, a recommended option and why.
- Puts the card in the thread and ends the agent's wait with your answer as the tool result. The recommendation is preselected, so accepting it is one click.
- Keeps every open question from all projects on the **Decisions** page, with a count in the sidebar, and sends a push.
- Keeps questions across plugin reloads and server restarts: the card comes back and the answer arrives in the thread as a message. An agent that asks the same questions again joins the open one instead of creating a second.
- Takes answers only from the card and the page. An agent can withdraw its own question, never answer it.

![The Decisions page: open questions from two projects and recent answers](screenshots/decisions-page.png)

## How it differs

- **Built-in questions** ([Ask User Question](https://getbb.app/marketplace/ask-user-question) and the providers' own question tools): a question in one thread. This plugin adds a required recommendation, one queue across projects, a rule that tells agents when to ask, and answers that agents cannot submit.
- **[Agent Inbox](https://github.com/KaviiSuri/bb-plugin-inbox):** collects every thread that waits for you, including approvals and errors. This plugin covers decisions only and fixes the format of the question.

## Settings

Settings → Installed plugins → Ask Owner, or `bb plugin config ask-owner set <key> <value>`.

| Key | Default | Meaning |
| --- | --- | --- |
| `language` | `en` | `en`, `ru`: the card, the page, the push and the texts agents get. |
| `push` | `on` | Push notification on a new question. |
| `cardDays` | `7` | How long a card waits, 1–7 days. |
| `promptRule` | `true` | Tell agents to use `ask_owner` for real decisions only. |
| `extraInstructions` | empty | Your own text appended to that rule, for example what you never want to be asked. |

`promptRule`, `extraInstructions` and the language of the tool instructions apply after `bb plugin reload ask-owner`. The rest applies at once.

## What it reads, writes, and shows the agent

- **Reads:** the asking thread's title and project name.
- **Writes:** questions and answers in the plugin's database, `<bb data dir>/plugins/ask-owner/data.db`. The plugin log records the first question of each decision.
- **The agent sees:** the `ask_owner` tool, a rule of a few sentences in its instructions, the `ask-owner` skill and the `bb decisions` command (`list`, `show`, `ask`, `withdraw`). Another plugin may register `bb decisions` too; `bb plugin run ask-owner` always reaches this one.
- **Network:** nothing of its own. The push goes through bb's built-in push notifications, with the thread title and the question in it.

### What "only the owner answers" means

No `bb` command and no plugin RPC method records an answer: the card and the page post to HTTP routes that require a browser origin. This stops an agent from answering by mistake or by one command. It is **not** a security boundary: bb gives plugins no proof of who sent a request, so a local process that forges browser headers gets through. Do not rely on it against a hostile agent.

## Requirements

- bb 0.52 or later.
- Tested on macOS with Claude Code. Other providers that receive bb plugin tools should work; agents without them can use `bb decisions ask`.

## Uninstall

```sh
bb plugin remove ask-owner
```

This deletes the settings. bb 0.52 keeps the database with your questions and answers in `<bb data dir>/plugins/ask-owner/`, and a reinstall picks it up; delete that folder to erase it.

## License

[MIT](LICENSE)
