You correct an agent, and the next thread makes the same mistake, because the correction stayed in the old thread. This plugin reads a project's recent threads and proposes small edits to the files agents read. You apply or reject each one.

## What you get

- A **Retro** page: pick a project, press **Run retro**, and one visible thread does the reading.
- Cards with one edit each, the reason, and the threads it came from.
- Git files get a commit on a separate branch and a PR; other files are edited in place with **Undo**.
- Rejected edits are remembered and not offered again.
- English or Russian.

## Settings

Notes added to every run, your own rule names, a commit suffix and a PR description template.

## Requirements and limits

- bb 0.52 or later, `git`, and `gh` for pull requests. The project must be on the bb server's machine.
- A run spends your agent provider's quota like any thread.
- Thread logs are untrusted text: read each card before you apply it. The page-only check on **Apply** is not a security boundary.
