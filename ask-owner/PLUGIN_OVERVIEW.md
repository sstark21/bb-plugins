Agents tend to bury a decision in a long reply, or to make it for you. This plugin gives them an `ask_owner` tool and a short rule: ask only what only you can decide, with options and a recommendation. You answer in the thread or on one page that collects every open question.

## What you get

- A card in the thread with the recommended option preselected; accepting it is one click.
- A Decisions page and a sidebar count for all projects, plus a push on a new question.
- Questions survive plugin reloads and server restarts.
- No `bb` command or RPC call records an answer, so agents do not answer for you by accident.
- English or Russian.

## Settings

Push on or off, how long a card waits, the rule on or off, and your own text appended to it.

## Requirements and limits

- bb 0.52 or later. No accounts, no external services.
- The owner-only check is not a security boundary: bb cannot prove to a plugin who sent a request.
