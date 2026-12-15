# Changelog

## 0.2.0 - 2026-12-15

First public release.

- A retro run reads a project's recent threads, blocking review findings and fixes after merge, and proposes small edits with their evidence.
- Apply, Undo and Open PR work from the Retro page only; rejected edits are not offered again.
- Edits to tracked files collect on a `retro/` branch; other files are edited in place with a backup.
- English and Russian (`language` setting).
- Settings for run notes, rule names, commit suffix and PR description.
