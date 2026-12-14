# Plugin Name

One sentence: what the user gets. The same claim as `bb.description`.

[README in Russian](README.ru.md)

![What the screenshot shows](screenshots/main-surface.png)

## Install

```sh
bb plugin install 'git:https://github.com/sstark21/bb-plugins.git@^X.Y.Z' --subdirectory <directory> --tag-prefix <directory>/
```

## What it does

- Three to five outcomes, each observed in a real run.

## How it differs

- **Built-in bb:** what happens without the plugin.
- **Closest neighbor:** what it does better, and what this plugin does instead.

## Settings

| Key | Default | Meaning |
| --- | --- | --- |
| `language` | `auto` | `auto`, `en`, `ru`. |

## What it reads, writes, and shows the agent

- **Reads:**
- **Writes:**
- **The agent sees:** skills, tools, and messages the plugin adds, and their token cost.
- **Network:** every host contacted, or "nothing leaves your bb client and server".

## Requirements

- bb version that was actually tested, operating systems, external tools and accounts.

## Uninstall

```sh
bb plugin remove <id>
```

What this deletes and what it leaves.

## License

[MIT](LICENSE)
