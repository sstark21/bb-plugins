---
name: large-attachments
description: "Bare file path in a message where an attachment would be: the Large Attachments plugin inserts it for files over bb's composer limit (35 MB). Use when a message holds such a path or one under plugins/large-attachments/uploads, when the user asks why a big file did not attach, or wants to change the threshold, search folders or upload fallback (RU: почему не прикрепился большой файл, файл больше 35 МБ, порог вложений)."
---

bb's composer rejects files over 35 MB. This plugin catches them on drop, paste and "Attach files", and puts the file's path into the message. Smaller files attach as usual. Answer the user in their language.

## Reading such a message

The path is a real file on the bb server's machine. Read it from disk in a stream or by sampling; it can be many gigabytes. Paths with spaces are wrapped in double quotes.

- A path in the user's own folders: the plugin found the original by name, size and modification time. Leave the file in place.
- `<bb data dir>/plugins/large-attachments/uploads/<date>-<id>/<name>`: the file was not on the server's machine (web, phone, remote client), so this is an uploaded copy. It is deleted after `retentionDays` (7 by default); copy it if it has to live longer.

## Settings

`bb plugin config large-attachments` shows them; `bb plugin config large-attachments set <key> <value>` changes one, and it applies to the next file.

- `searchFolders`: where the original is looked for, one folder per line. A file that lives elsewhere goes through the upload instead, so add its folder here.
- `thresholdMb`: files above it become paths. Lower it if a remote upload fails with "too large to upload over this connection" below 35 MB.
- `uploadFallback`: off means a file that is not found produces an error asking for the path.
- `maxUploadMb`, `retentionDays`, `language` (`auto`, `en`, `ru`).
