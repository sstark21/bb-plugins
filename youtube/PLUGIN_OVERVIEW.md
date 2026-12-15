Paste a YouTube link and get tasks for your bb projects: what the video says that is worth doing in your code, with effort, expected benefit and a done criterion.

- **Transcript** with timecodes: manual or automatic subtitles, else local whisper.cpp.
- **Summary** by Claude Code on your own account: the gist, the takeaways, the main points with timecode links and the slides cut from the video. The run that writes it can only read its own temporary folder.
- **Tasks**: for the projects you choose, each new summary is turned once into ranked candidates. "Take" starts a new thread in that project with the brief (or sends it to a thread you name); "Reject" keeps the reason so the idea does not come back.
- **Nothing happens on its own**: no projects chosen means no task runs, and only you can take or reject a task.
- English and Russian.

Needs macOS, `ffmpeg`, `deno`, `python3` and Claude Code; `whisper-cpp` for videos without subtitles. For personal use: downloading from YouTube is subject to YouTube's terms.
