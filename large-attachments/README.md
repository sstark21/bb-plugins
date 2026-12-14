# Large Attachments

Send files over bb's 35 MB attachment limit as a path your agent can open, instead of getting an error.

[README in Russian](README.ru.md)

![A 42 MB recording dropped into the bb composer goes in as its path, the small text file as a normal attachment](screenshots/path-instead-of-attachment.png)

## Install

```sh
bb plugin install 'git:https://github.com/sstark21/bb-plugins.git@^0.2.0' --subdirectory large-attachments --tag-prefix large-attachments/
```

## What it does

- Catches a file over the limit on drag and drop, paste, or **Attach files**, before the composer rejects it.
- Puts the file's path into your message. On the machine that runs bb this is your original file, and nothing is copied.
- From a phone, the web, or a remote client, uploads the file to the bb server in 2 MB chunks and inserts the server path.
- Leaves smaller files alone. They attach as usual, even when dropped together with a large one.

## How it differs

- **Built-in composer:** bb 0.52 rejects a file over 35 MB with an error.
- **[composer-dropzone](https://github.com/jasherjoshuachan/bb-plugin-composer-dropzone):** sends local files of any size as paths and has more ways to drop them. This plugin changes nothing until bb would refuse the file.

## Settings

Settings → Installed plugins → Large Attachments, or `bb plugin config large-attachments set <key> <value>`. Changes apply to the next file.

| Key | Default | Meaning |
| --- | --- | --- |
| `language` | `auto` | Notification language: `auto` (follows the browser), `en`, `ru`. |
| `thresholdMb` | `35` | Files larger than this go in as a path. |
| `searchFolders` | Downloads, Desktop, Documents, Movies, Videos, Pictures, Music, `/tmp`, `/Volumes` | Where the original file is looked for, one folder per line. |
| `uploadFallback` | `true` | Upload files that are not on the server's machine. |
| `maxUploadMb` | `4096` | Largest upload. |
| `retentionDays` | `7` | How long uploaded copies are kept. |

## What it reads, writes, and shows the agent

- **Reads:** the browser does not reveal where a file lives, so the bb server looks it up by name, size, and modification time: Spotlight first (macOS), then `searchFolders`, up to 4 levels deep. It reads file names and metadata, not contents. If only name and size match, that file is used.
- **Writes:** uploaded copies under `<bb data dir>/plugins/large-attachments/uploads/`, removed after `retentionDays`. The plugin log records file names and the paths found.
- **The agent sees:** the path in your message, and a short skill that explains how to read it. A large file read by an agent can use many tokens.
- **Network:** the plugin talks only to your own bb server. No telemetry, no external services.

## Requirements

- bb 0.52 or later.
- Tested on macOS. On other systems there is no Spotlight, so only `searchFolders` are searched.
- The plugin hooks the composer's DOM. A bb update that changes the composer can break it: large files would then show bb's usual error again.

## Uninstall

```sh
bb plugin remove large-attachments
```

This deletes the settings. Uploaded copies stay in `<bb data dir>/plugins/large-attachments/uploads/` and no longer expire, so delete that folder by hand. Your original files are never touched.

## License

[MIT](LICENSE)
