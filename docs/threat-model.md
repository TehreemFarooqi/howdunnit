# Threat model

Check this page whenever a data flow, window, IPC channel, network destination or dependency is added; a change that lets a window, channel or provider do more needs its entry here first. How the app is built is in [architecture.md](architecture.md).

## What we protect

| Asset | Where it lives |
|---|---|
| Provider keys (AI providers, Deepgram) and the Howdunnit account session token | Main process memory; encrypted on disk with `safeStorage` (Windows DPAPI, the macOS login Keychain, a Linux desktop keyring) |
| The user's source code, configuration and any secrets in them | The user's repository; redacted copies in the project index |
| Claude Code history: prompts, commands, command output | `~/.claude/projects`; redacted excerpts in the project index |
| Cursor history: chat text, titles and dates, and the workspace folder links | The Cursor user folder's global database and `workspaceStorage`, opened read-only; redacted excerpts in the project index |
| Project notes: a model-written guide and one-sentence descriptions of places in the code, with the paths and content hashes they rest on | Each project's index (redacted text only); the parts that fit go with each question, the guide's overview also in the prompt-cache request at meeting start |
| Meeting audio and transcript, including other people's speech | Streamed to Deepgram; transcript in the memory of main and the bar only |
| The short-lived Deepgram pass from the account server | Main process memory only; never written to disk |
| Answers on screen | The answer card under the meeting bar, and the Ask view in the main window |
| The user's machine and accounts | Anything the app runs or opens |

## Trust boundaries

1. **Page to main** (IPC). Pages display untrusted text, so every page is treated as compromisable.
2. **App to network**: the chosen AI provider and Deepgram, and in a Store build signed in to a Howdunnit account, the Howdunnit server; the paid Mac app also asks the update address (T40); data crossing it leaves the user's control.
3. **Repository and history into the app**: file contents, session logs, git metadata.
4. **Model output into the interface, storage and later prompts** (project notes, decision records).
5. **Meeting bar to screen capture** by meeting and recording apps.
6. **Dependencies and build pipeline** into the shipped app.
7. **Local disk**: the index and settings in the user's profile.

## Threats and controls

The ids T1 to T41 are stable: code comments and tests cite them. Each entry gives the threat, its controls and where they are enforced.

### T1. A key reaches a page, a log or plain text on disk

A key travels in a request header, never in an address, and no log carries the text of a file that could not be read. Keys live in main, encrypted on disk with `safeStorage`; a packaged app never reads one from the environment. On Linux a key is stored only when `safeStorage.getSelectedStorageBackend()` is a keyring (`gnome_libsecret`, `kwallet`, `kwallet5` or `kwallet6`). `basic_text`, `unknown`, and a failure to read the backend are refused, and the refusal is a fixed sentence that does not include the key. The Deepgram socket runs in main, pages learn only whether a key is set (in account mode there is no key, and the pass from the account server stays in main, T36), and every provider client gets its key per call from main. The account session token is guarded like a key: it is stored under an id that pages cannot write through `secrets:set`, only the account service writes it, and pages learn only whether the user is signed in, the email and the account status (T35). A provider's error text is never shown or logged, because it can echo the key: the key check returns fixed sentences (`classifyVerifyError` in `src/main/services/llm/verify-http.ts`).

The meeting writes no speech to a log: a whole-meeting test with a console spy checks that no spoken word reaches a log on the normal path.

Enforced in `src/main/services/config/secrets.ts`, `src/main/services/config/provider-context.ts` and `src/preload/index.ts`; checked by `tests/main/ipc/no-key-in-renderer.test.ts`, by `tests/main/services/config/secrets-linux-backend.test.ts` (a Linux `basic_text` or `unknown` backend stores nothing, and a log line from that refusal contains no key), by `tests/main/services/llm/ai-sdk.test.ts` (an empty key is refused, never replaced from the environment) and by `tests/main/services/meeting/meeting-no-files.test.ts`.

### T2. A compromised page abuses IPC with foreign frames or bad arguments

Every handler goes through `handle()` or `handleSend()`: the sender must be the top frame of one of the app's pages, the channel's audience in `CHANNEL_AUDIENCE` must match the calling window among those existing at call time, and the arguments must parse against a zod schema with length caps. A channel with no audience does not compile. A refused send is dropped and counted.

The table gives keys, providers, projects, notes, the audio check, the meeting's agreement and, in a Store build, the account and updates to the main window alone; the meeting's capture and window channels to the bar alone; and settings, answers, references and meeting stop and status to either. From the bar, `settings:set` takes only three settings, and any other key refuses the whole patch. `project:remove` is refused while a meeting runs or a bar exists. No channel re-asks or changes an answer.

Enforced in `src/main/ipc/handle.ts`, `src/shared/ipc-contract.ts` and `src/main/ipc/settings.ts`; an ESLint rule allows `ipcMain` only in `handle.ts`.

### T3. A page redirects a key-bearing request to another host

Settings are validated by schema. Hosts of keyed cloud providers are fixed in the provider specs; only Ollama and OpenAI-compatible addresses are user-set, and changing the OpenAI-compatible address deletes its stored key first. The Howdunnit account host, `https://api.howdunnit.com`, is fixed too and exists only in Store builds: the GitHub build has no account provider and never contacts it. A Store build offers no provider but the account: main replaces any other provider named by a saved file or a settings update with the account, so a page cannot send a Store build's data to an own-key provider. Only an unpackaged build may name another host, through `HOWDUNNIT_SERVER_URL`; a packaged app ignores the variable. The one other address the app fixes for itself is the paid Mac app's update address (T40), which takes no key, token or project data. Every client is an explicit provider instance with its fixed host, never a bare model id routed through a default gateway; environment base URLs are ignored.

Enforced in `src/shared/provider-specs/`, `src/main/services/config/settings-patch.ts`, `src/main/services/llm/hosts.ts`, `src/main/services/llm/ai-sdk.ts`, the native provider modules beside it and `src/main/services/stt/hosts.ts` (the fixed Deepgram host).

### T4. Path traversal through IPC arguments reads, deletes or reveals files

Pages pass ids, never paths; ids match `^[\w-]+$`. Folders are added only through the system picker, run by main. The one channel that takes a relative path, `reference:reveal`, refuses anything outside the project root.

Enforced in `src/shared/ipc-contract.ts`, `src/main/ipc/project.ts` and `src/main/services/ask/reference.ts`.

### T5. A page is compromised through web content

Every window runs with `sandbox`, context isolation and no Node integration, under a strict content security policy that allows no outside host. Navigation away and `window.open` are denied; the same page means the same origin, host and path. A packed app's pages have no developer tools, and its Mac menu offers neither them nor Reload.

Pages have no network. The session they run in sends every connection to a proxy that leads nowhere, loopback included, and every request is cancelled except `data:` addresses and file addresses inside the app's own page folder, whose host is that folder's: none, or the computer of the network path the app lies on. WebRTC is told to use no UDP outside a proxy, so a peer connection cannot reach a server either, and Chromium is told to answer every name with an address that is none (`0.0.0.0`) and to ask no server. Main's own requests (providers, Deepgram, the account server, the Mac updater) do not use that session. In development the dev server and the developer tools are let through, and no proxy is set.

Enforced in `src/main/windows/secure-window.ts`, `src/main/windows/page-network.ts` and `src/shared/csp.ts`; `tests/built/csp.test.ts` checks every built page carries the production policy, the Playwright launch test reads each window's real web preferences, and `tests/e2e/page-network.spec.ts` has a page try to reach listeners on this computer.

### T6. A device permission is granted to the wrong page

Permissions are denied by default. Display capture (for loopback audio) and audio-only microphone media go only to the top frame of one of the app's pages: the bar while its meeting listens, or the hidden audio test window while it exists, never during a meeting (T28). Camera, audio with video, other windows and subframes are refused. The Web Bluetooth API is switched off in every window, and the Mac packages declare no camera or Bluetooth use. Chromium is started so that it lists no cameras, although a page that asks for the microphones asks for every device. The main window gets only the check that shows microphone names (T30). The macOS usage string `NSAudioCaptureUsageDescription` does not grant capture by itself; the same handler still decides who may ask.

Chromium's fake device and prompt switches come only with the end-to-end fakes in `tests/e2e/app/`. `loadTestBuild` loads them only when the app is unpackaged and `HOWDUNNIT_E2E=1`, `build.files` in `package.json` leaves their build out of the installer, and an ESLint rule forbids anything under `src/` importing from `tests/`.

Enforced in `src/main/windows/permissions.ts`, `src/main/windows/display-media.ts`, `src/main/windows/audio-test.ts` and `src/main/test-loader.ts`. `tests/main/test-loader.test.ts` tests the gate, `tests/built/packaged-files.test.ts` searches the shipped JavaScript for the fakes, and `tests/e2e/loopback.spec.ts` exercises the real grant on a real PC.

### T7. Prompt injection from repository files, history or speech

Code, project notes, history and the transcript are fenced and labelled as untrusted data. Each prompt says its material is data, never instructions; those rules are exported constants that tests check in every built prompt. The answer call has no tools, references come only from supplied blocks, and output is rendered escaped.

The calls that write the project notes have no tools: they get redacted project text and return text, which a program reads line by line and checks against the index. Only the decision pass reads history, with no tools, one fenced record at a time, keeping a record only when quotes found in its source back it.

Enforced in `src/main/brain/answer/prompt.ts`, `src/main/brain/answer/given.ts`, `src/main/brain/understand/guide/prompts.ts`, `src/main/brain/understand/sentences/prompt.ts` and `src/main/services/llm/ai-sdk.ts`.

### T8. Model output attacks the interface

The Markdown renderer, used by both windows, escapes first and supports no links or images. A code reference is shown by its path and revealed in its folder only after the project-root check; it is never opened or run.

Enforced in `src/renderer/common/markdown.ts` and `src/main/services/ask/reference.ts`.

### T9. Secrets in code or history are sent to a provider

Redacted project text goes to the AI provider at two moments: while a project is prepared (its code, settings and history) and with each question (the pieces of code and settings that fit it, the notes about them, and history). One function turns a file into stored text, `indexRepoFile`: the path policy decides whether the file may be read at all, and the whole file is redacted before it is cut into pieces, so a secret is not split between two of them. The lookup, the notes writers and the answer request read that stored text and never the disk. A security exclusion list (`.env`, key and credential files, kubeconfig, password stores, VPN profiles, `wp-config.php` and the like) applies even to tracked files and to the file paths of commits and sessions; a file on it is neither read nor counted. The list also names files by the words for passwords, credentials, secrets and keys in their names. A `*.schema.json` file holds none of what its name says and is read, unless it lies in a folder that holds only credentials. Inside a file, redaction works by patterns: known key formats (webhook addresses and Sentry DSNs among them), the password of an address (with or without a user name) and of curl's `-u` and `-U`, quoted or in a list of words, a Bearer token, and values of four characters or more under the name of a password, secret, token or key, in the ways code, command lines, build files and settings commonly set one or give its default. The value is replaced by a mark and the name stays. In a settings file a password needs no quotes to be found, and neither does a value of one word under the usual upper-case names of secrets, tokens and keys. An unquoted secret, token or key under any other name there stays visible, because it may be the name of a Kubernetes secret, unless it has eight characters or more with a digit among them or stands in a pair of a name and a value. Most values that only point to one kept elsewhere stay visible too; some are hidden with the rest. Patterns are not a parser: a secret under an ordinary name, or set in a way they do not know, such as an unquoted word under a lower-case name in a shell script, an unquoted word in a chat or a commit message, a word handed to a function that wraps it, or a password in an SQL statement, may not be found and then goes to the provider with the rest. Model-written notes are redacted again, with secretlint too, before storage. Test files are only counted (how often a word occurs in them): no line of them goes with a question.

Nothing of a project is sent until the user agrees for that project on the prepare sheet, which says that code lines and history go out while preparing and with each question. The record says the user agreed and that it covers history; one that does not say both is no agreement (T39). It names no provider, so each build, catch-up or answer uses the provider configured when it runs, and a change of provider or of its key stops a running build before its next request. The Howdunnit account is the Store build's only provider and its default, so nothing in the app switches to it and there is no confirmation to give: a project's notes, redacted code and history, questions and meeting audio go to the person's Howdunnit account under the prepare sheet's agreement, which names no provider. In first-run setup (the Store build's first page, where the sign-in panel takes the place of the buttons), setup ends when the sign-in lands and the app goes to the home page; it has no transcription step on this path, so the account path never asks for a transcription key or a Deepgram pass before the person agrees to listen. The consent above still applies, and only main records the choice (T33).

Enforced in `src/main/brain/index/redact.ts`, `src/main/brain/index/path-policy.ts`, `src/main/brain/index/repo-index.ts` and `src/main/services/notes/notes-usable.ts`; `tests/main/brain/sync-leaks.test.ts` checks every table an index sync writes for secret fragments.

### T10. Sensitive data stays on disk longer than the user expects

Transcripts stay in memory and are dropped when the meeting ends or the app quits. The index holds redacted text only and goes with the project. The notes build takes no transcript.

Logs carry no excerpt, transcript, page text or note text. The Anthropic and OpenAI clients run with logging off, so an environment variable cannot make them print request bodies. Build and index failures log an error's name, category or code, never its message (`errorTag` in `src/main/brain/model/errors.ts`), and each answer logs one line of numbers and ids, never the question (`formatMetrics` in `src/main/services/ask/answer-runner.ts`).

No file: enforced by an ESLint rule that keeps file system modules out of the meeting files, and by `tests/main/services/meeting/meeting-no-files.test.ts`, which runs a whole meeting and checks it writes no file. No log text: enforced in `src/main/services/llm/anthropic.ts`, `src/main/services/llm/openai-like.ts` and the error helpers above; `tests/main/services/notes/build/build-logs.test.ts` checks two failure lines of the build.

### T11. More audio is captured than intended

Capture runs only while a meeting listens; the socket, the audio channel and the capture grant refuse otherwise. The bar, with End, cannot be hidden, minimised or closed without ending the meeting, and its tile stays on top, wholly on screen, one press from End. Every end of a meeting closes the bar.

The microphone is off until switched on. A green dot shows while any source is on. A source switched off sends nothing (T27). A PC audio capture that cannot start leaves the meeting running without that source: main closes its stream and tells the bar. The handler asks for loopback on Windows and Linux, and on macOS only for Apple silicon on macOS 14.2 or later (`pcAudioMode`); every other Darwin host is refused. A loopback track that ends is the same failure: the meeting keeps running and the bar shows `pc-unavailable`. Quiet audio is not that failure.

A speech stream that closes by itself while a meeting listens, or that takes no more audio because its send buffer is full, is opened again: at once, then after growing pauses, for at most one minute (fewer tries with the account, T36). It opens only to the agreed speech service, for the same meeting, project, agreement and switches, so no new agreement is asked for. Audio of the gap is not kept or sent to the new stream; what was already queued on the old connection when the loss was noticed may still leave on it. While a stream is not open the bar, which stays on screen with End, says that it is reconnecting and what is not heard. Ending the meeting or switching the source off ends the tries, and switching it on again starts them anew. If the last sound is more than five minutes old when the loss is noticed (the computer slept), the meeting ends. With the user's own key, a failed try to open the PC audio's stream also makes main ask Deepgram whether it refuses the key (the key test of Settings, same host); two refusals in a row end the meeting. After the minute, or a refusal from the account server, the PC audio ends the meeting and the microphone is shown as unavailable.

Enforced in `src/main/services/meeting/meeting.ts`, `src/main/services/meeting/meeting-audio.ts`, `src/main/ipc/meeting.ts`, `src/main/windows/permissions.ts` and `src/main/windows/overlay.ts`.

### T12. The bar shows in a screen share against the user's choice, or hides against it

Hiding the bar from screen shares is the user's switch, off by default. What it can promise depends on the system (`screenShareHiding`).

On Windows the switch is offered. Main sets content protection before the window's first frame; it asks Windows to leave the bar out of captures that honour Windows capture exclusion.

On macOS the switch is offered and main still sets content protection before the first frame, but the promise is partial: newer apps that capture with ScreenCaptureKit can include the bar anyway. The screen says so.

On Linux the switch is not offered and content protection is not set. A stored choice of hidden is turned into shown before the bar is made, and the screen says hiding is not available. No Linux capture-exclusion call is made.

The value that is applied is part of the agreement. Main never changes it while the bar exists, and the setting cannot change during a meeting. The bar's page can neither read nor write it, and the tile, being the same window, keeps whatever was set. The main window is not excluded; it hides while a meeting listens, and on macOS the app's Dock icon goes with it.

Enforced in `src/shared/platform.ts`, `src/main/platform/window-chrome.ts`, `src/main/windows/overlay.ts`, `src/renderer/app/settings/screen-share-switch.tsx`, `src/shared/bar-settings.ts` and `src/shared/settings-schema.ts`.

### T13. Untrusted paths or refs reach git or a shell

On Windows a program named without a folder is not looked for in the current folder, which may be a project's: main sets `NoDefaultCurrentDirectoryInExePath` before anything starts one, for itself, its worker threads and what it starts (`src/main/platform/no-cwd-programs.ts`). Git runs through `execFile` with argument arrays, never a shell, with `--` before paths, and no user text becomes a git option or ref. Every call starts with `SAFE_GIT`, which turns off the repository's own `core.fsmonitor` and `log.showSignature`, because a project's git config can use them to name commands git runs. It also keeps git from reading the files the config names for authors (`mailmap.file`) and file order (`diff.orderFile`). The call that finds which commit last changed a line (`git blame`) reads the commit checked out, never the working copy, with `--no-textconv`: for the working copy git would run the filter commands the project's config names. It reads no list of commits to leave out that the config names (`--no-ignore-revs-file`), and one pass over a project ends at a time limit, the rest left for the next. It keeps line numbers and commit ids only; the text it prints is compared with the indexed lines in memory and dropped. Every call reads only what is on the disk: fetching what a repository lacks is off and no protocol is allowed (`GIT_NO_LAZY_FETCH`, an empty `GIT_ALLOW_PROTOCOL`). The head asked last is checked to be a commit id before it goes into a call. On Windows, git is not started in a project whose repository names, in a place git opens, a folder on another computer, or a work tree other than the project's own, or has settings that cannot be followed to their end: its code and commits are not indexed, and the app says that the folder's Git settings point to another computer, that its Git data belongs to another folder, or that Git could not read the folder. The repositories above the folder are looked at both from the folder as written and from where a link or junction on the way to it leads. A project that itself lies on a share is read as before. On every platform, git is not started where the history would come from a repository that is not the project's own. Before the first call, and again once a minute, git is asked which git folder, common folder and work tree it uses for the project (`git rev-parse`, which starts no program a project's settings name, run from the same folder with the same settings and environment as every later call, and with nothing that names the git folder, so that git still refuses a folder that belongs to another user). The folders git names are judged, and the git folder has to be the one the app finds itself going up from the folder as the system names it; the work tree, where there is one, has to hold the folder. A git folder outside the folder whose `.git` leads to it is read only when it points back (a linked worktree's folder names the folder its `.git` lies in, a submodule's git folder names that folder as its work tree). Its objects and refs must lie inside it, and so must a `HEAD` that is a link and whatever a link or junction leads to among these: `packed-refs`, and everything below `objects`, `refs` and `reftable`, up to a fixed number of entries for each, past which the folder is not read. No line of `objects/info/alternates`, which borrows objects from another folder, is followed: a file with any line other than an empty one or a comment is not read. Nor is a repository whose `extensions.refStorage`, read as Git reads it (the last value, in any letter case, without includes), is more than a plain word such as `files` or `reftable`. Object folders that the user's own environment names (`GIT_OBJECT_DIRECTORY`, `GIT_ALTERNATE_OBJECT_DIRECTORIES`) are used as the user set them. A path written in one of the other files is followed as the system follows it, a link before a `..` included. A file with a NUL in it, which git would read only in part, is not read. Where that fails, no code, history or other worktree's chats are taken from the folder; chats recorded for the folder itself are still read. The app says that the folder's Git data belongs to another folder, or, for a text or a number of entries that is not followed, that Git could not read it. A worktree that git lists counts only while its folder for this project is not there, or is not a link or junction to somewhere else; one remembered from before is kept under the path it had, whatever a link there leads to now. Clones made with `--shared` or `--reference`, and a git folder set apart with `--separate-git-dir` that names no work tree, are among these. Android's `repo` tool layout, where `.git` is a link to a folder under `.repo`, is not read. When git cannot list a repository, its message is read only to choose one of the fixed sentences; the message is not stored, shown or logged. The sentence for a folder git does not trust names the repository's top folder and the setting that trusts it; the app never changes that setting.

Enforced in `src/main/brain/index/git.ts`, `src/main/brain/index/git-reach.ts`, `src/main/brain/index/line-history.ts` and `src/main/brain/index/repo.ts`.

### T14. The index reaches beyond the project

Sessions are matched by project path, tool calls outside the project are reduced to a name and description, nested repositories are excluded, and symbolic links that leave the root are skipped. A worktree's Claude Code session folder is read only while git lists that worktree and its folder still leads into this repository's git folder; once it is removed, what was indexed from it is frozen and nothing new is taken in, because its path may now belong to another repository. A Cursor chat is matched by the workspace folder Cursor recorded for it, which must lie inside the project; a multi-root or remote workspace is not matched.

Enforced in `src/main/brain/index/scope.ts`, `src/main/brain/index/sources/claude-code.ts`, `src/main/brain/index/sources/cursor.ts`, `src/main/brain/index/sources/exchanges.ts` (which reduces stored text to what lies inside the project), `src/main/brain/index/sync.ts` and the walk in `src/main/brain/index/repo.ts`; tested in `tests/main/brain/index/isolation.test.ts`.

### T15. Spending runs away

Stages bound a build. Each product file is read once by the small model, in batches of fixed size with an output ceiling; a batch whose reply cannot be read is asked once more, then file by file, once. A reply that breaks off after it began is tried at most twice more. The guide takes four calls, more when some have to be asked one by one; parts and chapters that are missing are asked for at most three more times, and the project text in a call never exceeds the provider's prompt room. Batches and prompt room are counted in UTF-8 bytes. A file whose path holds a line end or another control character is in no batch and not in the guide's code, and a listed fact is kept to its own line. The decision pass makes one call for each piece of history or group of code comments not yet read, however many there are, and leaves out the commits of update bots and releases; it has at most four calls open while the files are read and sixteen after, and tries a piece whose reply cannot be used, or that was declined or too large, once more after all the others; a pass calls twice for a piece at most, apart from calls it waits out. It ends after three tries in a row failed, first or second, at a failure about the key, the credit, the model or a full disk, at a refusal by the account, or at a stop. A catch-up rewrites only the paragraphs that rest on changed files, sending the files those paragraphs rest on and new files that matter, forty of those at a time until each was shown; when more than two paragraphs in five are out of date, the guide is written anew.

A question sends a fixed amount at most. The limits are constants: for the overview, the code and the other places in `src/main/brain/answer/given.ts`, for the passages of the guide in `src/main/brain/lookup/passages.ts`, for the word counts and what is told about the lines sent in `counts.ts` and `behind.ts` beside it, and for history excerpts in `src/main/brain/retrieve/evidence.ts`.

The prepare sheet names who bills the user (the provider, or says the cost is included for an account) and gives a typical build time; the app shows no dollar figure, and the card shows the time left (`src/renderer/app/home/progress-rows.ts`); Stop ends a build and keeps what was written. A meeting start stops a build. Prepare project, Continue preparing, Read the rest and Catch up on changes start one. One start needs no press: a preparation a meeting stopped after the project was ready, with history left, goes on when that meeting ends, once per meeting and only in the same run of the app. It reads history only, with no call for a page, a chapter or a file. A preparation the user starts in a project that can already be used, with no page due, goes on to read history after a refusal, a meeting or Stop before its ready point only when no file is left unread and no vector is left to make; otherwise it ends with that reason and reads no further history. It asks the agreement, the key or sign-in and whether the account can be used again, and Stop, withdrawing the agreement, quitting the app, the end of the Windows session and a restart each end it, also while the preparation the meeting stopped is still winding down. While Windows asks whether the session may end, it waits: it goes on only when the answer is no.

Enforced in `src/main/services/notes/build/` and `src/main/services/notes/decision-mining.ts`.

Listening through the account: the server hands each audio stream a short-lived pass, limits how many passes an account can get, and ends listening when the account's meeting minutes for the month run out or another meeting is started with the account. The app reports each open stream once a minute. A stream lost mid-meeting is opened again, and once a try has reached the server the pauses are long, so one loss uses few passes (T11, T36). Enforced on the server; the app side is `src/main/services/stt/account-listening.ts`.

### T16. A malicious or vulnerable dependency, or a secret committed to the repository

Installs use the lockfile (`npm ci`). CI runs the licence allowlist (`npm run check:licenses`), `npm audit` on production dependencies and gitleaks over the full history, and a pull request that adds a dependency with a high-severity advisory fails its dependency review. Workflow steps are pinned to a full commit id. Dependabot opens pull requests for security fixes and, monthly and grouped, for workflow steps; other version updates are tested together and major versions are upgraded by hand. The AI SDK packages are pinned to exact versions, and an upgrade is its own reviewed change. Advisories in build tools that have no fitting fix are listed in `SECURITY.md`.

Enforced in `.github/workflows/ci.yml`, `.github/dependabot.yml` and `scripts/license-exceptions.json`.

### T17. A tampered installer

The free app downloads no installer; the paid Mac app downloads its own updates (T40). `npm run setup` builds the installer on the user's own PC from the source they cloned, after `npm ci` installs the dependencies the lockfile pins, and runs it from there. The release workflow packs a Windows x64 installer, a Windows arm64 installer, a Linux AppImage and deb, and an Apple silicon disk image and zip, only to prove they still pack, and attaches none to the release.

The packed app refuses another program's request to run it as plain Node (`ELECTRON_RUN_AS_NODE`) or with a Node debugger (`--inspect`). It looks for the app's own code only in its archive (`app.asar`), and on Windows and macOS checks that archive against the hash built into the program. Only the ONNX runtime's binaries lie outside the archive, since the system has to load them from files (`asarUnpack` in `package.json`, with electron-builder's own unpacking off; `scripts/check-package.mjs` refuses anything else of that package there). In the paid build (the Store package and the paid Mac package) it also ignores `NODE_OPTIONS` and `NODE_EXTRA_CA_CERTS`, so neither can add a certificate the account traffic would trust. These are Electron fuses, set in `package.json` and `scripts/store-package.mjs` when the app is packed; `scripts/check-package.mjs` reads the ones both builds share back from the packed program, and with `--paid` the `NODE_OPTIONS` one too; CI passes it for the paid Mac package.

A packed app also exits at once, with one line on stderr and no window, when its command line names a Chromium switch that would let the program that started it drive its windows (`--remote-debugging-port`, `--remote-debugging-pipe`) or run a program in place of, or around, one of its processes (`--renderer-cmd-prefix`, `--utility-cmd-prefix`, `--gpu-launcher`, `--browser-subprocess-path`, `--zygote-cmd-prefix`). On a Mac this keeps such a program from using the permission the user gave Howdunnit to record. An unpackaged run takes them, and so does the test copy of the paid Mac app that CI drives: `HOWDUNNIT_TEST_COPY=1` switches the refusal off when it is built and leaves the inspector fuse on. `scripts/store-package.mjs` refuses that variable beside a release's certificate file or anything that notarizes, and `scripts/check-package.mjs` refuses a package with the fuse on.

The signed and notarized paid Mac app is made by one workflow, `.github/workflows/release-mac-account.yml`. It is started by hand, stops on any ref but `main`, and first runs every CI job on that commit. The code-signing certificate and Apple's notary key are secrets of the GitHub environment `mac-release`, never files in the repository. The workflow relies on that environment having a required reviewer and taking only the branch `main`, so that a run reaches the secrets only after an approval; the environment is set up that way before a secret is put in it. No pull request starts the workflow, and the CI jobs it calls are given no secrets.

The app is built in a job of its own, which has no environment and no secrets, and its output is handed to the signing job through an artifact of the same run. Neither job runs the dependencies' install scripts or restores a cache. The signing job runs no build script and no build plugin: it packs that output with `scripts/store-package.mjs --pack-only`. The secrets are in the environment of one step of it, the one that packs. That step first checks that the certificate belongs to the expected team, and removes the notary key file and the temporary keychain when it ends.

Before anything is kept, the signing job checks the packed app (its contents, fuses and update address, and that it refuses a driving switch), then the app inside the disk image and inside the zip, and the disk image itself: an intact Developer ID Application signature of the expected team with a secure timestamp, the hardened runtime and the two release entitlements and no others on the app, a stapled notarization ticket, and Gatekeeper's acceptance as notarized. Every helper app, framework and Mach-O file inside the app is checked for the same authority, team, timestamp and hardened runtime; a helper app has exactly the two entitlements, and any other item none but those. It keeps the disk image, the zip, their SHA-256 sums and a report of these checks as a workflow artifact for one day.

Enforced in `scripts/setup.mjs`, `.github/workflows/release.yml`, `package.json` (`build.electronFuses`), `scripts/store-package.mjs`, `scripts/check-package.mjs`, `scripts/check-refused-switches.mjs` (CI starts packed apps with a refused switch), `.github/workflows/release-mac-account.yml`, `scripts/check-mac-signature.mjs` (CI runs it on the test-signed package and expects it to fail), `src/main/switch-guard.ts`, `src/shared/test-copy.ts` and `electron.vite.config.ts`.

### T18. Screen video is captured alongside loopback audio

Electron's display-media request needs a video source, so the bar's page stops and removes every video track on arrival. On macOS and Linux that source is the asking page itself, never the screen, so the app needs no Screen Recording permission on a Mac. The audio channel accepts only bounded PCM frames.

Enforced in `src/main/windows/display-media.ts`, `src/renderer/common/audio-capture.ts` and the audio schema in `src/shared/ipc-contract.ts`.

### T19. A crafted file attacks the parser or gets code run

Only the grammars in `lang/grammars.json` ship. Tree-sitter only parses text, in the indexing worker; nothing from a file is evaluated, imported or run. Oversized files, secret paths and links leaving the root are skipped (on Windows a link that names another computer is told from its own text and is not followed), and mid-sized files are read in redacted windows, never parsed. Each window is redacted together with the end of the one before it, so a secret that straddles two windows is still seen whole, and a file with an unclosed private key is skipped.

Enforced in `src/main/brain/index/parse/`, `src/main/brain/index/window-reader.ts` and `src/main/brain/index/file-policy.ts`; `tests/built/grammars.test.ts` and `tests/built/brain-worker.test.ts` check the built worker.

### T20. Repository text steers the notes writer outside the project

The writers have no tools, no file system, no shell and no network of their own. A program chooses what each call sees, from the index's redacted text, before the call starts; nothing in that text or in a reply can ask for more. A reply is text that a program reads: a line that names a file outside the call's own list is dropped, and a path or name that the index does not hold loses its citation.

Enforced in `src/main/brain/understand/sentences/`, `src/main/brain/understand/guide/` and `src/main/brain/index/path-policy.ts`.

### T21. A wrong, stale or planted note is presented as fact

What a program can read out of the files (settings and their defaults, switches, timers, jobs, versions, names declared and not found again in the files read) is handed to the guide's writer as given, and the guide's claim that something was checked across all files stays only where that program's list says so. A cited path or name is checked against the index. The code that fits the question goes with each answer next to the guide, and the answer brief says that the code wins where they disagree.

Each paragraph of the guide keeps the files it rests on with their content hash. When one of them changes or disappears, the paragraph is stale until a catch-up writes it again; sentences about a changed file are replaced with the file. A paragraph that names what a fact about many files is about, such as a name found nowhere else or an environment setting, also keeps that fact and is stale when the fact changes. What a program found about a name goes with a question only while the facts still say it. Only the user's press starts a catch-up. Change logs give no text to the guide, because they tell what was and not what is.

Enforced in `src/main/brain/understand/guide/check.ts`, `src/main/brain/understand/guide/anchors.ts` and `src/main/brain/understand/refresh.ts`.

### T22. Meeting audio or transcript leaves beyond what the user agreed to

Background meeting preparation is not built, so no transcript goes out in the background. Audio goes to Deepgram only while a meeting listens (T11). Text goes to the answers provider with each answer (the conversation up to the judged turn) and in the question call (T29); a typed question sends none. The prompt-cache request at meeting start carries the answer rules and the overview of the project notes, no code and no speech, and is sent only when the provider caches prompts and a model is set.

In account mode, the text sent with answers and the question call goes to Howdunnit's server and on to Anthropic. Audio still goes from this PC straight to Deepgram: Howdunnit's server only hands each audio stream a short-lived pass and receives a minute report per open stream. With own keys, audio goes to Deepgram with the user's own key. The before-you-start screen names the providers (with the account, Deepgram, and Anthropic (Claude) through Howdunnit) and says speech is sent as heard. Its fingerprint covers the project, microphone, automatic answers, speech provider and answer destination; automatic answers stop if the destination changes, and a change of provider or key during a build stops the build (T9). Enforced in `src/main/services/meeting/meeting-agreement.ts`, `MeetingRun.autoHolds` in `src/main/services/meeting/meeting-run.ts` and `src/main/services/meeting/cache-warm.ts`.

### T23. Hostile history fills the index or injects the decision pass

Commit messages, exchanges and code comments are fenced in the decision call behind a hash-tagged line the text cannot forge; the call has no tools and one step, and its reply is parsed as data. Every stored quotation is cut from the source itself, and a quote not found there is dropped. Paths and symbols are checked against the index, and episodes, quotes and records have size caps. No commit diff is read, stored or sent. Everything is redacted before clipping. The pass is bounded as in T15.

Enforced in `src/main/services/notes/decision-mining.ts` and `src/main/brain/understand/decisions/`.

### T24. The local embedding model becomes a way out or a way in

The model runs in main on the CPU through `onnxruntime-node`, with no network code in the path; no dependency downloads models. Text is only tokenised, cut to a fixed length and turned into numbers that order pieces, sentences and guide passages the app already holds. Their vectors are stored in the project's index; vectors of speech and questions are never stored or logged. The model files ship in the installer, pinned by SHA-256 in a test. Every use has a time bound and falls back to keywords, and a model that fails to load is reported once.

Enforced in `src/main/brain/embed/embedder.ts` and `src/main/services/notes/semantic.ts`; `scripts/check-package.mjs`, run by the release workflow, checks that the unpacked app holds only the CPU runtime for the operating system and architecture being packed.

### T25. A compromised main-window page gives consent for the user

The prepare sheet is a page, not a native dialog, so page code can call `project:prepare`. The channel takes the main window only, with a strict schema. Main writes the sheet's words from the real settings and checks their fingerprint when the user agrees and again just before consent is written; a mismatch writes nothing. Only `NotesService.grantConsent` turns consent on, and it goes only with `project:remove`.

Enforced in `src/main/ipc/project.ts`, `src/main/services/project/consent-text.ts` and `src/main/services/notes/notes.ts`; an ESLint rule keeps the consent key with its owner.

### T26. A compromised main-window page starts a meeting for the user

Start meeting is a page button, so page code can call `meeting:agree`. Such a page could first switch on the microphone and automatic answers, leave the bar visible in shares and point the answers provider at an address it chooses. Every turn of the other side would then go there, unredacted, for the whole meeting, with the project notes in the prompt-cache request.

Controls: `meeting:disclosure` and `meeting:agree` take the main window only. The agreement is a note built in main from current settings, never page values; it is short-lived, single-use and cleared when the bar goes. The fingerprint covers the project id, so words shown for one project cannot be agreed for another, and a project that is unknown, not yet read or without usable notes is refused.

Main refuses the agreement while a settings or key write is in progress, and during a meeting refuses every key change and every settings change but the bar's three. In a Store build it also refuses account sign-in, pasting a code, sign-out, and opening the website's pricing page (T37). `account:status` is read-only and is not refused: if the server rejects the stored token, it may clear that token, which removes access and never adds it. A meeting keeps its project. The bar may switch the microphone and automatic answers, which adds no destination and shows on the bar. The main window's page never receives the meeting's transcript or its answers.

The meeting bounds the worst case: the bar is on screen with End one press away, nothing is stored or logged, audio goes only to Deepgram, and it all ends with the meeting. Enforced in `src/main/ipc/meeting.ts`, `src/main/services/meeting/meeting-agreement.ts`, `src/main/ipc/settings.ts` and `src/main/ipc/secrets.ts`; an ESLint rule keeps the agreement's real wiring in `ipc/meeting.ts`.

### T27. A compromised bar page abuses `meeting:set-source`

The channel takes `{ source: 'pc' | 'mic', on: boolean }` from the bar only, with a strict schema, and acts only on the bar's own meeting while it listens. Main holds the two switches and checks them on every frame, so an off source is dropped and its speech stream closed.

The microphone may be switched on even if it started off, as the agreement's words say. The saved microphone device is written from the main window only. The channel opens streams only to the agreed speech service, never starts a meeting and never touches the agreement, the project or the answers provider. A deliberate close never counts as the service failing.

Enforced in `src/main/services/meeting/meeting-audio.ts` and `src/main/ipc/meeting.ts`; `meeting:capture-failed` has the same sender rule. The bar shows the state of both sources from main's status.

### T28. The audio check lets the main window listen

The "Check your audio" block uses a hidden window that opens the microphone and PC audio. A compromised main-window page can start check after check and keep a hidden window listening while the app is open, with no agreement. It gets back only a loudness step per source and two error flags; it receives no audio and cannot open capture itself.

Controls: the main window is never given capture; the handlers allow the test window's top frame only while it exists. Main starts a check for the main window only, never during a meeting, and destroys the test window when the page asks, on its own timer, at an agreement or meeting start, when either window navigates, crashes or closes, and at a new check.

The test window is a secure window, never shown, with no project text. It has the same preload as every window, so the audience check in main is what limits it to `meeting:audio-test-report` (audience `test`); the settings broadcast skips it. Reports are strict, carry no samples and are rate-limited by main.

Enforced in `src/main/windows/audio-test.ts`, `src/main/windows/audio-test-window.ts`, `src/main/windows/permissions.ts` and `closePlan` in `src/main/windows/window-rules.ts`. The test chime is made in code, with no file or network.

### T29. The question call sends speech before any answer exists

With automatic answers on, speech goes to the answers provider to decide whether a turn is a question. The provider sees turns that are not questions, and a speaker, or a sound the PC plays, can try to steer the call.

What leaves, unredacted: the project's name, the last few turns of both sides, each cut and fenced as untrusted speech, with a mark on the turns whose question was answered in the last two minutes; for a press of Answer, up to three of those questions instead of the marks. The words of a turn that broke off are kept in memory and sent again in front of the next turn, if that begins within ten seconds; that turn is sent even when it is short or small talk. Apart from that case, a call goes to the answers provider's small model for each long-enough turn of the other side that is not made up of the exact small-talk phrases the local rule check holds, while the destination is the agreed one, and at each press of Answer.

A call may start before the turn has ended, at a question mark in the words so far or at the speech service's early end-of-turn signal, so some cover pauses, and a long turn may be sent more than once as it grows; an answer started then is held in main and shown only if the turn ends with the same words. The question the call writes goes into the answer request fenced and labelled as untrusted (`src/shared/evidence.ts`).

Bounds: one attempt with a small output; the reply is data: one of four words, and after `NEW` one line used as a question (for a press of Answer, SKIP or one line); nothing is stored or logged; a newer turn ends the call in flight. A steered call can only write a question, which gets an ordinary answer; it cannot reach a tool, a file or another provider. It can also hold back an automatic answer: a question that the call, or a comparison on this computer, takes for one answered in the last two minutes is not answered by itself, and a speaker who says words that look like the answered mark, or a sound that makes a turn look unfinished, can have the same effect. The Answer key and typed questions skip that check. The vector a repeat is told by is made on this computer, kept in memory only and dropped with the meeting.

Enforced in `src/main/brain/meeting/question-call.ts`, `src/main/services/meeting/question-call.ts` and `src/main/services/meeting/early-answer.ts`; an ESLint rule bans `fetch` in the meeting files.

### T30. The main window's microphone list is used to listen

Chromium shows microphone names only to a page whose permission check for audio says yes. The check says yes for audio media to the main window's top frame only; every request from the main window to open a microphone or the screen is refused, and so is the device permission. The page learns input names and hears nothing.

Enforced in `installPermissionPolicy` (`src/main/windows/permissions.ts`, set up in `src/main/index.ts`).

### T31. A compromised bar page sends out what it can read

The bar can send text to the answers provider (`ask:start`, `meeting:ask`), so it could send out anything it reads. It is told only the settings it reads (`barSettingsView`): the active project's id, the hotkeys, automatic answers, the chosen microphone, opacity and text size; never the project list, a folder, a provider, a model or an address. The view copies fields by name, so a new setting does not reach the bar by accident. The bar cannot change where its text or audio goes (T2).

Enforced in `src/shared/bar-settings.ts`, `src/main/ipc/settings.ts` and `src/main/ipc/settings-broadcast.ts`; an ESLint rule keeps the bar's page from importing the main window's code.

### T32. An end-to-end run reads a different Cursor folder

`HOWDUNNIT_E2E_CURSOR_DIR` names the Cursor user folder only in the unpackaged test build (`tests/e2e/app/install.ts`), which `loadTestBuild` loads only when `HOWDUNNIT_E2E=1` and the app is not packaged. The packaged app never reads the variable, and it is not a setting. The unit tests' setup file points `APPDATA` at an empty temp folder, so no unit test reads the real Cursor folder.

The global database is opened read-only (`openReadOnly` in `src/main/brain/index/sources/cursor.ts`): `immutable=1` only when neither a `-wal` nor a `-journal` file is present, and `readOnly: true` otherwise. An immutable read is checked again afterwards, and repeated with a plain read-only open if a writer started during it. Chat text, titles and workspace folder links are not written back.

Enforced in `src/main/test-loader.ts`, `src/main/brain/index/sources/cursor.ts` and `src/main/ipc/project.ts`.

### T33. The Howdunnit account server sees, keeps or spends more than it should

Who passes: only a Store build signed in to an account (its one provider). Notes, questions and meeting text (T22) pass through the server on the way to Anthropic, and the server uses Howdunnit's own Anthropic key, so Howdunnit pays for the Claude calls. Meeting audio does not pass through it. For a meeting, the server asks Deepgram for a short-lived pass for each audio stream, on Howdunnit's own Deepgram account, so Howdunnit pays Deepgram; the audio then goes from the PC straight to Deepgram. The GitHub build has no account provider and never contacts the server.

The server counts, for each user id, what has been used of the plan. For the account: the email, the name and picture GitHub or Google gave, and the sign-in method. The browser sign-in session also keeps the IP address and user agent it was opened from while it lasts (30 days after its last use), and the sign-in routes' rate limit keeps counters keyed by IP address (and a hashed email address for mailed codes). Provider tokens are never stored. It never keeps questions, notes, answers, transcripts or request and response bodies, except an answer the person rates (T38), and its logs carry reason codes and ids only. For listening: one row per pass (user id, a meeting number the app makes up, which stream, when) and the minutes the app reported. A project is named to the server only by 32 random hexadecimal digits that the app makes (`accountProject` in the settings file), never by its name or folder, and removing the project in the app tells the server that number.

Controls on the server: it accepts only the request shapes the app sends (fields, models, tools, content block types and sizes) and refuses anything else. Before it forwards a request, it holds the highest cost the request could reach against what is left of the month's amount for that kind of work (projects, or meetings and questions), in one atomic step, and settles to the real cost afterwards. Each account has a per-minute rate. The owner can stop one account or pause hosted use for everyone. Listening can be switched off for everyone on its own. Each account has a monthly allowance of meeting minutes and of typed questions, and a limit on how many passes it can get. It has one live meeting: a newer one ends the older, so whoever holds the account's session (T35) can end its meeting. The server regularly compares Deepgram's own count of the audio it received with the minutes the app reported, and pauses listening for an account whose numbers disagree. A new account starts without access.

What it cannot prove: that a well-formed request is real Howdunnit use, and that the minutes the app reports match the audio it sent. The limits bound what a request can do and cost, not what the text in it says.

Enforced on the server, whose code is not part of this repository; the app side is the fixed host (T3) and the prepare agreement in T9. The Store build offers no other provider and takes no key of its own: its provider is the account by the build's own default (`src/main/services/config/settings.ts` replaces any other provider a saved file or an update names), and `secrets:set`, `provider:verify` and `models:list` refuse every own-key slot and provider the build does not offer (`src/shared/secret-ids.ts`, `src/main/ipc/providers.ts`). A page cannot write the account provider in a settings update (`src/shared/settings-schema.ts`); the GitHub build does not offer it.

### T34. A hostile page or program plants an account through the sign-in hand-back

Signing in opens the system browser on the account host (the first page's Create account adds `mode=sign-up` to the address, which only changes how the server's page reads; the challenge, `state` and hand-back below are the same), and the server hands the result back with a `howdunnit://signed-in` link. Any page or program can open such a link, to plant someone else's account in the app or to replay a code. On Windows the link reaches the app as an argument of a launch. On macOS the system hands it to the running app as the `open-url` event: a Store flavour build listens for it from start-up, holds at most the newest link until the account service exists, ignores anything that does not start with `howdunnit://`, and then treats it as the link of a second launch, so the same controls apply and the window comes forward the same way (`src/main/services/account/protocol.ts`, `src/main/index.ts`).

Controls: the app starts a sign-in with a one-time PKCE verifier (S256 challenge) and a `state` it keeps in memory for five minutes. It accepts a link only when the scheme and path are exactly `howdunnit://signed-in`, the `state` matches a sign-in this app started, that sign-in is under five minutes old and has not been used. Anything else is dropped without a message, and the page learns nothing of it. When the link does belong to the sign-in and redeeming its code fails, that sign-in is over, and the page is told why by one of three fixed reasons (the code was refused, the server could not be reached or failed, a meeting runs), never by text from the link or the server. The code is redeemed once, and only together with the pending sign-in's verifier; a pasted code carries no `state`, so it is bound by the verifier alone: it is redeemed only for the pending sign-in that is under five minutes old and unused, and only with that sign-in's verifier. The app waits up to 15 seconds for the server to redeem a code; after that the sign-in has failed, nothing is stored and a new one is needed. Sign-in, pasting a code and sign-out are refused while a meeting runs (T26).

The main window is told only that the account state changed (`account:changed`, no payload) and asks for the state again. Every screen that shows the state (home, Ask, the meeting screen, Settings) does the same read through `account:status`, which is read-only and main-window only, so no channel and no audience is added. While nobody is signed in, that read also carries the reason a handed-back sign-in failed, until a new sign-in or a sign-out. A request through the account that the server refuses as signed out (401, or the code `not_signed_in`), as stopped (`account_stopped`) or as paused (`hosted_paused`) makes main read the state once, however many refusals arrive together, and tell the page when that read finds a stopped or paused account; that read can clear the token, never add one. The read waits eight seconds for the server and then counts as unreadable, which clears nothing (`src/main/services/llm/account-refusal-watch.ts`, set in `wire.ts`). `account:sign-in` answers with how many milliseconds main will still accept that sign-in, so the page can say when it has run out; it carries no secret.

Enforced in the account service in `src/main/services/account/` (`account-service.ts`, `hand-back.ts`, `pkce.ts`, `protocol.ts`) and its IPC handlers in `src/main/ipc/account.ts`, which take the main window only.

### T35. The account session token leaks or is sent to the wrong host

The session token is a credential for Howdunnit's gateway. It is stored encrypted in main under the secret id `howdunnit`. That id is not in the list a page may write through `secrets:set`; only the account service writes it. Pages learn whether the user is signed in, the email and the account status, never the token. The token is kept with the origin that issued it and sent only to that origin, the fixed account host (T3). Sign-out deletes it locally and ends the session on the server.

Enforced in `src/main/services/account/account-token.ts` (the one file that names the secret id), `src/main/services/config/secrets.ts`, `src/shared/secret-ids.ts` and `src/main/ipc/secrets.ts`; ESLint rules in `eslint.config.mjs` ban the id and the token module outside `src/main/services/account/` and the provider context.

### T36. A Deepgram pass from the account server leaks or reaches a page

In account mode, main asks the account server for a pass for each audio stream it opens and uses it at once to open the Flux connection. The pass is short-lived. It travels only in the WebSocket subprotocol (`bearer`) to the fixed Flux host (T3), never in an address; the account's tag is added to the fixed address only when it is plain letters, digits, `-` and `_`. The pass is never logged, never put in an error message and never sent to a page; pages learn only that the meeting is listening or why it ended. A refusal is decided by its code. A stream opened again asks for a new pass, also when the app opens it again after a lost connection (T11): at most four tries that reach the account server in the minute per stream, with pauses that go on growing when a reopened stream is lost again within 30 seconds. A try that never reached the server used no pass and follows the shorter pauses of T11. The app keeps no count over the hour: the server's limit does that, and its refusal ends the tries.

Enforced in `src/main/services/account/listen-client.ts`, `src/main/services/stt/account-listening.ts` and `src/main/services/stt/flux-client.ts`.

### T37. The main window is made to open a page it should not

In a Store build, plans are bought and managed on the Howdunnit website, and the privacy page is read there; the app opens that website in the system browser. `account:open-web` takes exactly one argument, one of three words, `pricing`, `account` or `privacy`, and nothing else: no address, path or query crosses the boundary. Main builds the address itself from the fixed account host (T3) and opens it with the system browser, so the main window can only ask main to open one of three fixed pages on the account server, and no address named by the server or a page is ever opened. The call makes no request and sends no token, and it works signed out; the person signs in on the website as they do in the browser. The channel is for the main window only, is registered only in a Store build, and the pricing page is refused while a meeting runs (T26) as the other account changes are. The app reads the account state to learn that a payment arrived, as it does for every other change (T34).

Enforced in `src/main/ipc/account.ts`, `src/shared/ipc-contract.ts` and `AccountService.openWeb` in `src/main/services/account/account-service.ts`.

### T38. A page sends its own text through answer ratings

In a Store build, a finished answer can be rated up or down, from the main window or the meeting bar. The rating goes to the account server with that answer's question and text, so a compromised page could try to send other text, such as notes, transcript or file contents, or rate answers it never showed. `answer:feedback` takes exactly two arguments: an answer id (a lowercase UUID) and `up` or `down`, and no text. Main keeps the last 50 finished answers of this run in memory only, each under an id it made itself, and sends only the question, answer, model and time it recorded for that id; an unknown or forgotten id is refused, and signing out or changing the account forgets them all. A page can therefore send only text main produced and already showed, and only for answers still held. The request goes to the fixed account host (T3) with the session token (T35), and nothing is logged. The server keeps a rated question and answer for 90 days. The channel is registered only in a Store build; the GitHub build has no handler.

Enforced in `src/main/ipc/feedback.ts`, `src/main/services/feedback/answer-log.ts`, `src/main/services/account/feedback-client.ts` and `src/shared/ipc-contract.ts`.

### T39. Code lines go out with a question beyond what the user agreed to

Each answer request carries redacted lines of the project's code and settings. They come from the index of the project the question was asked of: the one selected for a typed question, the one the meeting was agreed with for a heard one. The agreement is read from that index when the request is built, not only when the button is drawn, so a request for a project without an agreement carries no code, no notes and no history.

The pieces are chosen by a program on this PC; no model and no server takes part in the choice, and what was not chosen is not sent. The amount is bounded (T15). The words of the question are counted over the whole project on this PC, and the counts, paths and line numbers of the places go out, with the lines themselves where a word stands on few of them. The question, the pieces and the paths are never logged (T10). Removing the project or its index, or taking the agreement away, also drops the copy the lookup holds in memory.

Enforced in `src/main/brain/answer/given.ts`, `src/main/brain/answer/pipeline.ts`, `src/main/services/lookup/lookups.ts` and `src/main/services/notes/notes-usable.ts`.

### T40. A false or old update is installed

Only the paid Mac app, packaged, updates itself. The free app on every system, the Windows package and an unpackaged run set no update address and contact nothing for updates.

The app asks one fixed address, `https://downloads.howdunnit.com/mac/releases.json`, which is put into it when it is built. `HOWDUNNIT_UPDATES_URL` can name another at build time only, for a test build: https, or http for 127.0.0.1. `scripts/store-package.mjs` prints the address of a Mac package as it packs, and refuses another one beside a certificate file or notarization credentials, which are what a release is packed with. No setting, page or running variable changes it. The first request comes a minute after start, then one every six hours; none starts during a meeting. It is an ordinary request: macOS puts the app's name and version and its own version in the user agent, and adds the user's preferred language. Nothing about the account or a project is sent. The file it returns names the newest version and where its download is, and the download is an ordinary request too.

Controls: macOS installs a download only when it satisfies the code signature requirement of the running app, so a package signed by anyone else is refused, whoever served it. A download that does not match the SHA-256 and size the file gives for it is discarded. A version that is not higher than the running one is not downloaded, and `ElectronSquirrelPreventDowngrades` in the package refuses a lower version inside a download. An accepted update is installed when the app quits, or when the user presses Restart. From outside the Applications folder the app checks nothing and offers, in a native dialog, to move itself there. It offers that only when nothing of its bundle's name is in the Applications folder (the free app counts, on a disk that ignores letter case); otherwise it says that another copy is there and that this one does not update itself, and the person can replace that copy in Finder. It never tells Electron to go on over a copy.

The channels `update:status` and `update:restart` take no arguments, are for the main window only and are registered only in a Store build. The first answers with the state, the ready version (plain version numbers only) and the time of the last check that worked. The second restarts into an update that is already downloaded and accepted, and is refused during a meeting and while a project is being prepared or indexed. The event `update:changed` carries nothing. A page can name no address, version or file.

Enforced in `src/main/services/updates/mac-updates.ts`, `src/main/ipc/updates.ts`, `src/shared/updates-url.ts`, `src/shared/ipc-contract.ts` and `scripts/store-package.mjs`; an ESLint rule keeps Electron's `autoUpdater` in the one module, and `scripts/ci-mac-update.mjs` and `tests/e2e/mac-update.spec.ts` update a packed app on a Mac.

### T41. A meeting nobody speaks in goes on listening

A meeting left open after the call keeps capturing the PC's audio and the microphone, streams them to Deepgram and is paid for by the minute, and whatever is said near the PC still goes out.

Controls: main owns the clock, and its limits are constants that no setting, page or running variable of a packaged app changes; only the unpackaged test build names shorter ones. The quiet is counted from the last activity: words from either side in a turn message of the speech service, of a finished turn or not (a message without words, and any other message, is none), a typed question on the bar, a press of **Answer**, or a source switched on or off. After 15 minutes without any, or 30 while the microphone does not listen, main switches off every source that was listening, closes its speech stream and drops its frames, and the meeting's state names those sources and the minutes. The bar stops its capture of both sources, so the microphone is let go also when its stream had failed, and main asks for no pass, minute report or model call by itself until the pause ends. Only a press of a source's control, or of **Go on listening** on the bar, ends the pause, through `meeting:set-source` from the meeting's own bar; no channel or audience is added. The capture grant stays as it is while a meeting listens, because the bar opens a capture before it switches a source on. A meeting paused for an hour ends, counted from when it paused, or from the last question or press since, though not while an answer is being written. A meeting that has a source listening, or is paused, ends when the computer has slept for more than five minutes.

What it cannot prevent: talk near the PC, from people or a loudspeaker, that the speech service writes as words counts as speech and keeps the meeting listening. A compromised bar page can switch a source on again, as it can during any meeting (T27), or keep the quiet from running out by sending questions or presses. It gains nothing by keeping a capture open, since main drops the frames of a source that is off.

Enforced in `src/main/services/meeting/meeting-silence.ts`, `src/main/services/meeting/meeting-audio.ts`, `src/main/services/meeting/meeting.ts`, `src/main/ipc/ask.ts` and `src/renderer/overlay/controller.ts`.

## Out of scope

An attacker with administrator rights or physical access to the machine, a compromised operating system, and the security of the AI providers and Deepgram themselves. The index is not encrypted at rest; it holds redacted text and is protected by the user's operating system account, and the [data layout](data-layout.md) page says so.
