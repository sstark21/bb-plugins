# YouTube to Tasks

Turn a YouTube video into tasks for your [bb](https://getbb.app) projects: what is worth doing in your code, with effort, expected benefit and a done criterion.

[README in Russian](README.ru.md)

![Task candidates made from one video, with Take and Reject](screenshots/tasks.png)

## Install

```sh
bb plugin install 'git:https://github.com/sstark21/bb-plugins.git@^0.2.0' --subdirectory youtube --tag-prefix youtube/
bb youtube doctor
```

Then open the **YouTube** page in bb, choose the projects on the **Tasks** tab and paste a link.

## What it does

- Makes a transcript with timecodes: manual or automatic subtitles, else local whisper.cpp.
- Writes a summary with takeaways, timecode links and the slides cut from the video, using Claude Code on your own account.
- Turns each new summary into up to four task candidates for the projects you chose, ranked by benefit per hour.
- **Take** starts a new thread in that project with the task, or sends it to the thread whose title you set. **Reject** keeps your reason, so the same idea is not proposed again.
- Does nothing on its own with your tokens: no projects chosen means no task runs, and summaries are made only when you ask.

![A summary with takeaways and timecodes](screenshots/summary.png)

## How it differs

- **Built-in bb:** an agent can be asked to watch a link, but there is no transcript pipeline, no cache and no list of ideas you already turned down.
- **[summarize](https://github.com/steipete/summarize):** handles many more sources and does scene-based slides and OCR. This plugin covers only YouTube, and goes one step further: from the video to a task in your bb project.

## Settings

`bb plugin config youtube set <key> <value>`, or bb's plugin settings.

| Key | Default | Meaning |
| --- | --- | --- |
| `language` | `en` | `en` or `ru`: page, CLI, summaries and tasks. |
| `summaryLanguage` | empty | Another language for summaries and tasks, for example `German`. |
| `focus` | work with AI agents | What the takeaways are picked for. |
| `summaryModel` | `sonnet` | Claude Code model for summaries and tasks. |
| `taskProjects` | empty | bb projects that get tasks, comma separated; `label=bb name` shows another name. The Tasks tab fills this in. |
| `tasksThread` | empty | Send taken tasks to the project's thread with this title instead of starting a new one. |
| `shareProjectRules` | `false` | Let the task run read your agent rules (see below). |
| `slideCrop` | empty | Crop slides of a channel: `@channel=left,top,right,bottom` as fractions, rules separated by `;`. |
| `whisperModel` | `~/.local/share/whisper-models/ggml-large-v3-turbo.bin` | Model for videos without subtitles. |

## What it reads, writes, and shows the agent

- **Reads:** the videos you give it. With `shareProjectRules` on, also the first 3,000 characters of `~/.bb/AGENTS.md`, the first 2,500 of each chosen project's `AGENTS.md` or `CLAUDE.md`, the descriptions of your locally installed plugins and of the skills in `~/.bb/skills`; these go to the model. If a plugin with id `hub` is running, its reports appear as a second source.
- **Writes:** transcripts, summaries, slides and tasks under `<bb data dir>/plugins/youtube/files`; yt-dlp and Pillow in `~/Library/Caches/bb-youtube`; a whisper model in `~/.local/share/whisper-models` when you download one. Video and audio are deleted after processing.
- **The agent sees:** the skill `youtube` (its description costs about 120 tokens in every session) and the `bb youtube` command. A taken task arrives as a message; a new thread starts working on it at once, with the project's default provider, model and permission mode. No agent tools are added.
- **Network:** YouTube (through yt-dlp, and thumbnails in your browser), PyPI (first run and `bb youtube setup --upgrade`), Hugging Face (only for `setup --model`), and Anthropic through Claude Code.
- **Untrusted text:** the runs that read video text can only read their own temporary folder. Still, a task is written by a model from a stranger's video: read it before you take it.
- **Owner-only actions:** taking, rejecting and restoring a task work only from the page. The server refuses requests without the browser's `Origin`; this is not proof against a local program that forges browser headers. Settings, the task projects among them, can also be changed with `bb plugin config`, like any plugin's.

## Requirements

- bb 0.52 (tested with 0.52.0), macOS. Linux and Windows are not tested.
- [Claude Code](https://claude.com/claude-code) logged in (tested with 2.1.346). Summaries and tasks spend your usage: one 5-minute video took about 21k tokens for the summary and 8k for the tasks.
- `ffmpeg`, `deno`, `python3`: `brew install ffmpeg deno python`.
- For videos without subtitles: `brew install whisper-cpp` and `bb youtube setup --model large-v3-turbo` (1.6 GB; `base` is 148 MB and less accurate).

## Limits

- YouTube limits automated requests. On a subtitle limit the plugin falls back to audio and whisper; when YouTube asks to "sign in to confirm you're not a bot", wait and try later. The plugin does not use your YouTube cookies.
- One job runs at a time.
- Downloading from YouTube is subject to YouTube's terms. Use it for your own notes, and respect the authors' rights.

## Uninstall

```sh
bb plugin remove youtube
```

This deletes the plugin's settings, transcripts, summaries and tasks. It keeps the plugin's log, the cache in `~/Library/Caches/bb-youtube` and downloaded whisper models: delete those by hand.

## License

[MIT](LICENSE)
