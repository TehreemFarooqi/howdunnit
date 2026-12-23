# Changelog

All notable changes to Howdunnit are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Changed

- **Store build: the Howdunnit account is the only way to answer.** It has no key fields, no provider list and no "Use your own API keys" button, and meetings always listen through the account. Answers are on the account from the first start: there is no "Use Howdunnit account for answers" button or confirmation to switch to it, and the build takes no own key (every key write, connection test and model list for another provider is refused). A failed answer or notes build says so in the account's words, never naming a provider, key or model. The GitHub build is unchanged.
- **Store build: plans are bought on the website.** The plan step has one button that opens the pricing page in your browser, where you buy a plan with the same account, and then waits for the payment. Settings shows **Manage account**, which opens the account page on the website, in place of **Manage billing**. Usage meters stay in Settings.
- **Deepgram does not keep meeting audio for training.** Every meeting audio stream opts out of Deepgram's Model Improvement Program, so Deepgram keeps the audio only as long as it takes to transcribe it.

### Fixed

- **A question at the end of a long turn is heard.** When someone talked for a while and asked at the end, the step that writes the question out in full got only the first 400 characters of what they said, so the question could be missing. It now gets the end of the turn, the same part the check for a question reads.
- **A clear question is not offered up for skipping.** When the check had already found that a turn asks something, the same step was still told that it could reply that nothing was asked, and then no automatic answer came. It is now told only to write the question out.
- **History left unread is read again.** When the app closed while a preparation was reading the project's history, or a preparation stopped at its limit of history for one build, the card said Ready and the rest of the history was never read. The card now says **Ready, history left** with how many pieces are left, and **Continue preparing** or **Catch up on changes** reads them.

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
