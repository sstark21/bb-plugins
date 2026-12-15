# bb plugins

Plugins for [bb](https://getbb.app), the agentic IDE. Independent work, not affiliated with or reviewed by the bb team.

| Plugin | What you get | Install |
| --- | --- | --- |
| [Ask Owner](ask-owner/) | Agents bring you only real decisions, with options and a recommendation, answered from the thread or one queue. | `bb plugin install 'git:https://github.com/sstark21/bb-plugins.git@^0.2.0' --subdirectory ask-owner --tag-prefix ask-owner/` |
| [Large Attachments](large-attachments/) | Files over the 35 MB attachment limit go in as a path instead of an error. | `bb plugin install 'git:https://github.com/sstark21/bb-plugins.git@^0.2.0' --subdirectory large-attachments --tag-prefix large-attachments/` |
| [Retro](retro/) | Repeated mistakes in your bb threads become small instruction fixes that you approve one by one. | `bb plugin install 'git:https://github.com/sstark21/bb-plugins.git@^0.2.0' --subdirectory retro --tag-prefix retro/` |
| [YouTube to Tasks](youtube/) | A YouTube video becomes a summary with slides and task candidates for your bb projects. | `bb plugin install 'git:https://github.com/sstark21/bb-plugins.git@^0.2.0' --subdirectory youtube --tag-prefix youtube/` |

Plugins are full-trust code that runs inside your bb server. Each README says what its plugin reads, writes, and sends.

## Repository layout

One directory per plugin, listed in [`.bb/plugins.json`](.bb/plugins.json). Releases are tags `<directory>/vX.Y.Z`.

## Development

Needs Node 24, [bun](https://bun.sh), [gitleaks](https://github.com/gitleaks/gitleaks), and the `bb` CLI.

```sh
scripts/check.sh                              # everything CI runs
scripts/check.sh large-attachments            # one plugin
scripts/release.sh large-attachments 0.2.0    # check, then create the release tag (never pushes)
```

Commit with `TZ=UTC git commit`; the leak check rejects the owner's commits that carry a local time zone.

A new plugin starts from [docs/PLUGIN_README_TEMPLATE.md](docs/PLUGIN_README_TEMPLATE.md).

## License

[MIT](LICENSE)
