bb rejects attachments over 35 MB with an error. This plugin catches such a file before the composer does and puts its path into your message, so the agent opens it straight from disk. Smaller files attach as usual, even when dropped together with a large one.

## What you get

- Drag and drop, paste and **Attach files** all work.
- On the machine that runs bb, nothing is copied: you get the path of your original file.
- From a phone, the web or a remote client, the file is uploaded to the bb server in 2 MB chunks and you get the server path. Uploaded copies are deleted after 7 days.
- Notifications in English or Russian.

## How it works

The browser does not reveal where a file lives, so the bb server looks it up by name, size and modification time: Spotlight first on macOS, then the folders listed in the settings. If only name and size match, that file is used.

## Requirements and costs

- bb 0.52 or later. No accounts, no external services, nothing leaves your bb server.
- Spotlight lookup is macOS only; other systems search the listed folders.
- A large file read by an agent can use many tokens.
