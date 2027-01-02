# Changelog

All notable changes to Howdunnit are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- **A meeting nobody speaks in stops listening.** After 15 minutes without anyone speaking or a question from you (30 while the microphone is not listening), the sources that were on are switched off and the microphone is let go. **Go on listening** on the bar switches them on again, and typed questions work meanwhile. A meeting left paused for an hour ends.

### Changed

- **Errors say what failed.** A failure Howdunnit did not expect now says what did not happen, the cause when it is known (a full disk, a file in use, no permission), and a code to report, in place of "Something went wrong".
- **Shorter text throughout the app.** An agreement you already gave still counts.
- **An earlier question no longer comes back by itself.** In a meeting, each new turn is judged on its own, with the turns before it as background. A turn that breaks off, such as "and what if", waits up to ten seconds and is normally joined to what the same side says next. Replies, questions about running the call and questions that have nothing to do with the team's work are meant to start no answer.
- **Answers make fewer remarks about themselves.** The instructions no longer ask the model to say that it lacks the exact thing. It gives what it knows about the question.
- **One press reads the whole history.** Preparing used to stop after 150 pieces of Git history and conversations, and asked for **Continue preparing** again and again. It now reads all of it in one go. The project is ready as soon as the project notes are written, and the history goes on being read while you use it. A project with a long history sends more in that one go than one press sent before.
- **Commits of update bots and releases are no longer read for decisions.** They stay in the search.
- **The card says why history is left.** A project you can use is shown as **Ready**, with the reason and a **Read the rest** button, where it said **Stopped** or **Ready, history left**. A fault of Howdunnit's own is no longer blamed on the AI provider.
- **A meeting only pauses the reading of the history.** Once the project is ready, the reading goes on by itself when the meeting ends. Quitting the app or pressing **Stop** ends it until you press **Read the rest**.
- **More kinds of keys and passwords are left out of what is read.** More key formats, passwords in addresses and `curl` commands, and more files that hold credentials, such as kubeconfig and `wp-config.php`. A project prepared before reads its files and conversations again on your computer.
- **On Windows, programs such as Git are started only from your PATH,** never from the folder the app happens to be in.
- **No Reload or Developer Tools in the installed Mac app's menu,** and the installed app's windows have no developer tools on any system.
- **A Gemini key is sent in a request header,** no longer as part of the address, and a damaged settings file is logged by the kind of error only.
- **The app's windows have no network.** They load only the app's own files. Connections to your providers are made by the app itself, as before.
- **Only a project's own Git data is read.** A folder whose Git data lies elsewhere is read only when it belongs to the folder, as with a worktree or a submodule. A folder that borrows Git data from another folder, as a clone made with `--shared` or `--reference` does, one whose settings keep its branches in another place, or one made with `--separate-git-dir`, is not read, and the app says so. A link in another worktree does not bring in another folder's chats.
- **Long conversations are read faster on your computer.** Claude Code sessions are read up to four at a time. This uses more memory while it runs, and is left out on a computer that is short of it.

### Fixed

- **A project card no longer stays on "A meeting is running" after the meeting.** It could keep that line, with **Catch up on changes** greyed, when a setting had been changed during the meeting.
- **The line after a catch-up says what was done.** It no longer reports 0 changed files or 0 pages, and says when history was read.
- **The finished "Reading the code" row stays on the project card.** While a project was being prepared, the row could vanish for about a second when the writing of the notes began.
- **Preparing gets its speed back after the AI provider slows it down.** Howdunnit sends fewer requests at once when the provider asks it to. It stayed at the lower number until the end; now it climbs back.

## [0.6.0] - 2026-12-30 · Fewer unwanted answers, and Mac fixes

Howdunnit gives fewer automatic answers nobody asked for, and fixes problems found by using it on a real Mac. Projects prepared with 0.5.0 stay ready.

### Changed

- **Fewer automatic answers nobody asked for.** In a meeting, a long turn without a question mark is now checked before it counts as a question. A question that repeats one from the last two minutes is not answered again by itself, unless its answer failed, was stopped or was replaced. **Answer** always answers.
- **On a Mac, Howdunnit leaves the Dock during a meeting.** It comes back with the main window. An icon you keep in the Dock stays, and so does one the Dock shows among its recent apps.
- **The Mac app no longer declares camera or Bluetooth use.** Howdunnit uses neither.
- **The packed app cannot be started as a plain Node or with a Node debugger.** It ignores `ELECTRON_RUN_AS_NODE` and `--inspect`. It looks for the app's own code only in its archive, which Windows and macOS builds check before they use it.
- **The packed app does not start with a page debugger or a wrapper program.** It exits at once when started with `--remote-debugging-port`, `--remote-debugging-pipe` or a switch that runs one of its processes through another program, such as `--renderer-cmd-prefix`.

### Fixed

- **Setup on a Mac says Mac.** The transcription step said a meeting sends everything your PC plays.
- **The audio check no longer hears its own chime as your voice.** What the microphone picks up while the chime plays does not count, so **Microphone heard** is not shown for the chime alone.
- **A Mac asks less for your folders.** Preparing a project on the Desktop, or in Documents or Downloads, no longer lists the folders beside it. If macOS asks for such a folder, it now says why.
- **A refused permission on a Mac says how to turn it on.** The audio check and the meeting bar name the list in System Settings.
- **The Settings button sits at the right edge on a Mac.**

### Known limitations

- With macOS set to show recent apps in the Dock, which is its default, the icon stays there during a meeting.
- Text documents such as a README or a runbook are not read, so information found only there can be missed.
- The packages are built on your computer and are unsigned.

## [0.5.0] - 2026-12-26 · Answers from the code

Howdunnit now reads exact facts out of your code before any question is asked, and an answer rests on the lines of code that fit the question as well as on the project notes.

### Changed

- **Projects have to be connected again.** A project prepared with an earlier version cannot be opened: its card says that another version made its index. Remove it, then connect its folder and prepare it again.
- **The project notes are written from the code itself.** A program reads exact facts out of the code and settings, a small model writes a sentence about each place that decides something, and the notes model writes the notes in a few calls. The model does not need to support tool calls.
- **Answers rest on the code, not only on the notes.** The lines of code and settings that fit a question now go to your provider with it, redacted like the rest of the project, so an answer can name exact values. The prepare sheet and the screen before a meeting say so.
- **Catch up on changes rewrites by paragraph.** Only the paragraphs that rest on changed files are written again; the rest of the notes stay word for word. When more than two paragraphs in five are out of date, the notes are written anew.
- **What is left out of a project.** Files with names such as `passwords.yml`, `credentials.json` or `api_keys.txt` are never read. Passwords and keys written into code or settings are redacted in more of the ways they are written, such as the default of a setting, a command-line flag or a container's environment. Redaction can still miss one.
- **Spoken questions are worked on sooner.** In a meeting the work starts at the question mark in what is being said, not only when the speech service signals that the turn is ending. The answer is still shown only when the turn ends with the same words.
- **Deepgram does not keep meeting audio for training.** Every meeting audio stream opts out of Deepgram's Model Improvement Program, so Deepgram keeps the audio only as long as it takes to transcribe it.
- **One refused piece does not stop a preparation.** A batch of files the provider declines, refuses, finds too large or answers unreadably is asked again file by file, and a file that still fails is left out. When no reply of the model can be used, the preparation stops and says so instead. A part of the notes the provider declines to write says so in its place. The card counts both. A part of the notes refused without a reason does not stop the other parts from being written.

### Fixed

- **Mac audio no longer needs Screen Recording.** Howdunnit asked macOS for the screen to get at the sound, so on a Mac without that permission a meeting could not hear the others. It now needs only the permission to record system audio. If you allowed Screen Recording for howdunnit, you can switch it off.
- **A locked settings file no longer costs the project list.** When another program held `settings.json` as the app started, the next save wrote over it with defaults. Nothing is saved until the file can be read.
- **A question at the end of a long turn is heard.** When someone talked for a while and asked at the end, the step that writes the question out in full got only the first 400 characters of what they said, so the question could be missing. It now gets the end of the turn, the same part the check for a question reads.
- **A clear question is not skipped as easily.** When the check had already found that a turn asks something, the same step was still told that it could reply that nothing was asked, and then no automatic answer came. It may now do that only for social talk.
- **History left unread is read again.** When the app closed while a preparation was reading the project's history, or a preparation stopped at its limit of history for one build, the card said Ready and the rest of the history was never read. The card now says **Ready, history left** with how many pieces are left, and **Continue preparing** or **Catch up on changes** reads them.
- **A meeting says why automatic answers stopped.** A refused key, no credit, a spending limit, an unusable model or an account reason is now shown once on the bar.
- **A lost connection no longer ends a meeting or goes unnoticed.** The speech stream is opened again for up to a minute, and the bar says it is reconnecting; after a long sleep of the computer, or a refused Deepgram key, the meeting ends and says why. An unplugged microphone is shown as unavailable, and the microphone button says when it is waiting for the microphone.
- **Fewer questions are lost in a meeting.** A turn that only looks like a greeting is checked instead of dropped, a failed early check no longer counts as "no question", a very long turn keeps its end, and an answer prepared half way is asked afresh.
- **Ollama gets the whole request.** Howdunnit asks for a context large enough for it, and waits up to two minutes for the first word from your own server. Preparing a project does the same, and a computer without enough memory for the model is told so.
- **A long rate limit is reported at once** instead of ending as "took too long" after 15 seconds.
- **First-run setup scrolls when it does not fit**, so its buttons can be reached in a small window.
- **Settings say what is wrong with what you typed.** A server address that is not complete stays in the field with a sentence, Enter saves a pasted key, and testing before that asks you to save it first. A connection test with no internet says who could not be reached.
- **Screens and messages are plainer.** The cursor lands in the bar's question field, keyboard focus stays on a card when its button goes, blocks of code wrap inside the answer, errors during a meeting say that Settings is for afterwards, a meeting with nothing heard yet is not shown as an error, and a stopped card names only the buttons it has.
- **The app no longer lists cameras.** Listing the microphones listed the cameras as well, although the app never uses one.
- **The card says why a preparation stopped and what to do.** A spending limit, a model the key may not use, a request that is too large and a declined request each have their own sentence. A reply the provider's safety rules broke off, or one that did not end normally, is no longer stored as if it were whole.
- **A folder Git cannot read says which problem it is.** Git missing, a folder Git does not trust, settings that point to another computer and other failures each say what to do, and what was read before stays usable. An index made by another version, a full disk and a folder with no code or settings Howdunnit can read say what to do as well; such a folder is not prepared.
- **Removed worktrees and links.** Chats of a worktree are read only while its folder still belongs to the repository. On Windows, a link in a project that points to another computer is not followed.
- **One file or one reply does not stop the rest.** A locked or vanished file is counted and the reading goes on; a folder whose capitals differ from the ones Git lists is read; files the model can never read no longer stop every catch-up; a reply that breaks off again and again is tried three times, not for ever.
- **Catch up on changes shows every new file that matters**, not the first forty, and asks only for the closing chapters that are missing.
- **The app is held less while it prepares a large project**, and vectors of texts that are gone are deleted.
- **Damage is said and kept.** A damaged index has its own sentence, and a damaged settings file is copied aside before a new one is written.

### Known limitations

- Text documents such as a README or a runbook are not read, so information found only there can be missed.
- A repository is read as it is on the disk. History or files that a partial clone lacks are not fetched, so they are not in the index.
- On Windows, the code of a project whose repository uses a folder on another computer is not read, and the app says so. A project that itself lies on a share is read as before.
- The packages are built on your computer and are unsigned.

## [0.4.0] - 2026-12-19 · Linux and macOS

### Added

- **Linux, x64 and arm64.** `npm run setup` builds the app and installs it. On Debian and Ubuntu it installs a deb with `sudo apt-get install`; on other distributions it builds an AppImage, copies it to `~/.local/bin/howdunnit.AppImage` and adds the app to the application menu. PC audio, the microphone and the Answer shortcut work as on Windows. PC audio is what the computer plays on its default output, through PulseAudio or PipeWire with its PulseAudio service. Keys are encrypted with the desktop keyring (GNOME Keyring or KWallet); without one, a key is not saved and the app says so. On a Wayland session the app restarts itself under XWayland so the bar stays on top.
- **macOS 14.2 or later on Apple Silicon.** `npm run setup` builds `howdunnit.app` and copies it to `~/Applications`. Mac audio asks macOS for permission to record system audio the first time it opens, and the microphone asks for its own permission. Keys are encrypted with your login Keychain.

### Changed

- **Typed answers start sooner,** and the model always answers from the project notes and history it was given. "Not found" appears only when the lookup found nothing.
- **The first run opens on a new first page,** with the key fields on it.
- **A finished answer shows only the question and the answer.** The time taken, the "Dunnit" label and the cost line are gone. The preparing card no longer shows spend; it still shows the time left.

### Known limitations

- Intel Macs and macOS before 14.2 are not supported. After each update on macOS, macOS asks once for your login keychain password before the app can read its saved keys. Choose **Always Allow**.
- Hiding the meeting bar from screen shares is not available on Linux.
- The packages are built on your computer and are unsigned.

## [0.3.0] - 2026-12-14 · Cursor chats

### Added

- **Cursor chats.** Howdunnit now reads the Cursor chats for a project's folder as well as its Claude Code sessions, with the same redaction and the same limits on what lies outside the project. Answers can draw on them. Cursor's own files are opened read-only and never changed. A project prepared before this version takes in its Cursor chats the next time you catch up on changes, under the agreement it already has, and its card says how many were added.

### Fixed

- **One unreadable conversation no longer stops an update.** A Claude Code session or Cursor chat that cannot be read keeps what was stored from it and is tried again at the next update, while the rest of the history is updated.

### Known limitations

- Windows 10 and 11 on x64 or arm64. The installer is built on your PC and is unsigned.
- Cursor chats are read from the Cursor folder of your own Windows account. A chat opened in a multi-root or remote workspace is not matched to a project.

## [0.2.0] - 2026-12-07 · Windows on Arm

### Added

- **Windows on Arm.** `npm run setup` now builds and installs a native arm64 app on an Arm PC, where it used to refuse the PC. Use the ARM64 build of Node 24: setup builds for the architecture of the Node that runs it. The installer file is now named for its architecture (`howdunnit-Setup-0.2.0-x64.exe`, `howdunnit-Setup-0.2.0-arm64.exe`).

### Security

- **`ws` 8.23.1.** The WebSocket package inside the OpenAI and Google clients answered every ping without a limit, so a peer could use up memory ([GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr)). Howdunnit does not use those clients' WebSocket features, and the installed app now carries the fixed version.

### Known limitations

- Windows 10 and 11 on x64 or arm64. The installer is built on your PC and is unsigned.
- 32-bit Windows is not supported.

## [0.1.1] - 2026-12-01 · Faster indexing of long call chains

### Fixed

- **A long chain before a call no longer slows indexing.** In files read without a syntax tree, a line with a long chain of names and dots before a call (`a.b.c.name(`) could take seconds for each name, so a file written that way could stall **Prepare project**. Such a line is now read at once.

## [0.1.0] - 2026-12-01 · First public release for Windows

Howdunnit's first public release brings project Q&A and a live meeting bar to Windows. Build project notes from your code, Git history, and Claude Code sessions, then ask how something works or why it changed.

### Added

- **Project notes.** Preparing a project writes a page for each thing the system does, a page on its settings, and an overview of the whole system. Decisions found in Git and Claude Code history explain why things are the way they are.
- **Answers with sources.** Ask a question and get a short answer, with the code files behind the project notes it used. "Why" questions also draw on the project's history.
- **Live meeting bar.** Transcribes the call with Deepgram and answers questions from the other people on the call without a key press (auto-answer), or any question when you press **Answer**.
- **Meeting switches, off by default.** Before each meeting a screen shows where each thing goes, offers an audio check and has three switches, all off by default: the microphone, auto-answer and hiding the bar from screen shares.
- **Changes during a meeting.** The bar switches the PC audio, the microphone and auto-answer on or off, and collapses to a small tile. A green dot on the bar and its tile shows whenever a source is on. Provider settings, keys and capture exclusion are locked until the meeting ends.
- **Your choice of provider.** Anthropic (default), OpenAI, Google Gemini, Ollama, or an OpenAI-compatible endpoint. Keys are encrypted by Windows and never reach the app's pages.
- **Preparation you can stop and resume.** The project card shows progress and, for priced models, estimated spend. Stop keeps completed work, **Continue preparing** picks up after a restart, and **Catch up on changes** rewrites the pages whose files changed.
- **Windows setup from source.** Run `npm run setup` from the release tag to build and install for your Windows account.
- **Howdunnit Billing Sample.** Run `npm run sample` to try questions with synthetic code and Git history.

### Known limitations

- Windows 10 and 11 on x64. The installer is built on your PC and is unsigned.
- Claude Code is the only supported source of coding-assistant history. Facts found only in prose documentation can be missed.
- Preparation has no spending cap. Ollama needs a model that can call tools to prepare a project.
