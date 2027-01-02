# Architecture

How Howdunnit is put together: the pieces, how a question becomes an answer, where the trust boundaries are and where to start reading. Details live in the code. [threat-model.md](threat-model.md) lists the risks and their controls, [privacy-and-consent.md](privacy-and-consent.md) says what is sent where, and [AGENTS.md](../AGENTS.md) holds the rules for changing the code.

## What it is

Howdunnit is a desktop app for Windows, Linux and macOS, built with Electron and TypeScript. You connect a local repository you built with Claude Code or Cursor, and it answers questions about that project, typed or heard live in a meeting. Answers come from the lines of code and settings that fit the question, from project notes a model wrote ahead of time, from the project's commit messages and Claude Code and Cursor conversations, and from decision records read out of them.

## How an answer is made

Connecting a folder indexes it on this PC, with no model and no network. A worker thread walks the project's files (git's own list in a git repository), skips secret files and prose documentation, redacts secrets, parses code with tree-sitter and stores symbols, imports, calls, text chunks and pieces of code and settings in one SQLite file per project, with full-text search. Programs also read exact facts out of those files: settings and their defaults, switches, timed jobs, versions and names that nothing uses. The history is stored beside them: commit messages with the names of the files they touched (never a diff), and the Claude Code sessions and memory notes and the Cursor chats recorded for the folder. When git cannot list a repository's files (git is missing, does not trust the folder's owner, is pointed to a folder on another computer, would read Git data that belongs to another folder, or fails for another reason), no code is read, what an earlier reading stored stays in use, and the card says which of these it was. A folder that holds no code or settings, whether it is empty, all left out, or only pictures or documents, is read but not prepared: nothing is sent, and the card says to check the folder and its `.gitignore`. A project counts as read only while it has a finished index of its code. A file that is locked, not permitted or gone during a reading is counted and the reading goes on; what an earlier reading stored of a locked one stays. When the project folder itself goes, the reading fails and nothing is marked as deleted. Where the file system ignores case, a file git lists under other capitals than the disk keeps is read as that file. An index SQLite cannot read is said to be damaged.

Preparing the project writes the project notes once, after the user agrees on the prepare sheet. No model searches the project: a program chooses what each call is given, and no call has tools. A small model writes, file by file, a sentence about each place that decides something and the questions that end there. The notes model reads the code itself, cut to what carries a fact, with the program's facts, and writes a guide in a few calls: an opening on the whole system, one page per part and closing chapters that look across all the parts, such as what can be set. Decision records are mined from code comments, commit messages and conversations, and each is kept only when a quote found in its source backs it. The history is read in one pass, without a limit on its size, that starts beside the guide's parts; commits of update bots and releases are not read for decisions, and stay searchable. The project is ready when the files and the guide are done, and the pass goes on with whatever history is left; what it finds is put to use while it goes on. A preparation that can no longer become ready, because the opening failed, the files ended in an error or no part could be stored, starts no further history call. Once the project is ready, whatever stops the history leaves the preparation finished, with the reason on record. A meeting only pauses it: the reading of the history, and nothing else, goes on by itself when the meeting ends, unless the app was quit or restarted meanwhile. A project that can already be used, with no page due, is ready again after a refusal, a meeting or Stop that a later preparation meets before its ready point, as long as every file was gone through, vectors included; with a file left unread or a vector left to make it ends there with its reason.

Trouble with one piece of the project does not stop the rest. A batch of files that the provider declines, refuses, finds too large or twice answers unreadably is asked again file by file, once. A file that fails alone is left out: it is on record, its code is still found and given to answers, and it is asked about again when its content changes. A refusal that gives no reason leaves a file out only when another reply of the run could be used. A declined file is left out at once. A run stops asking once three different files have failed alone, refused without a reason, too large or unreadable, with no usable reply in between, or eight when this model has given a usable reply about the project before, in this run or an earlier one: the calls under way are let finish, none of those files is left out, the next run asks them again, and the stage ends with the last of their errors. In a later run, one of them that is unchanged and fails alone again is left out at once and not counted, when this model has given a usable reply before and the failure was not a refusal without a reason; what was recorded goes when a run ends well. A call for parts or closing chapters of the guide, or to write paragraphs again, that stays refused without a reason, with nothing less to ask with, is asked page by page. What still stays refused is left missing or out of date, the rest is stored, the history is read, and the preparation then ends saying the request was refused; continuing asks only for what is missing. The same request goes out at most twice in a run. A reply that breaks off after it began counts as a try of its call, at most two more; a call that reached no one is waited for. A part or closing chapter of the guide that is declined alone holds a text that says so, and a page declined when it is due to be written again keeps its old text and shows **Out of date** until a file it rests on changes. A declined overview is asked for once more, then the preparation stops. A failure about the key, the credit, a spending limit or the model ends the preparation at once. A project whose only gaps are these is ready, and its card counts them.

A question needs no model to find its material. The project is held in memory, and a program picks the passages of the guide and the pieces of code and settings that fit, by words, by meaning (a small embedding model on the CPU) and by the links between pieces. With them go short lines about other places, a count of where the question's words occur, the commits and decisions behind the lines shown, and history excerpts. The overview of the guide goes first with every question. When nothing matches, the answer is `NOT_FOUND` with no call. Otherwise one streamed call to the user's provider writes the answer, and every reference shown comes from a block the app supplied.

In a meeting, the meeting bar (the small always-on-top window) captures the PC's audio (and the microphone, if switched on) and sends frames to the main process (main), which streams them to Deepgram Flux (with the user's key, or, with the account, with a short-lived pass from Howdunnit's server for each stream). A local rule check reads each turn of the other side, when it ends and already at a question mark or an early sign of its end. With automatic answers on, a small model call says what the turn does and writes a new question out in full, and that goes down the same answer path. The Answer button and shortcut do the same for the turn just heard. A speech stream that is lost mid-meeting, or whose send buffer is full, is opened again for up to a minute while the meeting stays (`meeting-audio.ts`); the meeting's state says which source is reconnecting, and the audio of the gap is dropped. After a sleep of more than five minutes the meeting ends instead. An account has one live meeting: when another is started with it, the server refuses the older one's next pass or minute report, and that meeting ends with a sentence saying so. A paused one learns of it when it is switched on again. After 15 minutes with no words from either side, no question and no press on a source (30 while the microphone does not listen), main switches off the sources that were listening and the meeting's state names them as paused (`meeting-silence.ts`); the bar stops its capture and offers **Go on listening**, which switches them on again. A meeting paused for an hour ends. When a question check or an automatic answer fails for a cause only the person can remove (the key, credit, a spending limit, the model, or one of the account's reasons), the meeting's state carries the sentence a typed question would show and the bar shows it, once per cause, until an answer succeeds, or, for a cause only a question check met, until a check does. A request that is too large, and a server at the user's own address that cannot be reached, are shown too; passing trouble (busy, a rate limit, the network, a time-out) is not shown for automatic answers.

```
 Connect folder ──► index (worker thread, no network)
                     code: files, symbols, calls, pieces, facts     (redacted, FTS5)
                     history: commit messages + file names, Claude Code and Cursor sessions

 Prepare (consent) ─► notes build on the user's provider, no tools
                     every file: sentences + local vectors          (beside the rest)
                     opening ► parts + closing chapters, beside them decisions from all the history
                     = ready ► the history still unread

 Question ──────────► lookup in memory, no model call
   typed, or           guide passages, code and settings, other places, counts
   heard and           history, what was changed and decided about the lines shown
   written out         nothing found ► NOT_FOUND
                     ► one streamed answer call (overview first) ► references from supplied blocks

 Meeting: PC audio (+ mic) ► main ► Deepgram Flux ► turns
          turn ► rule check ► question call (small model) ► Question
```

## Principles

- Local first, bring your own key: the app talks only to the AI provider the user chose and, in a meeting, to Deepgram; in account mode the meeting's speech goes to Deepgram with a pass from the Howdunnit account server; the paid Mac app also asks its update address (T40). The GitHub build has no telemetry, no account and no backend; only a Store build can sign in to a Howdunnit account (see Provider capabilities).
- Models read before the question; at question time there is a local lookup and one answer call, and an answer, once given, is final.
- At question time no file of the project is read: the lookup works on the redacted index, so the code an answer gets is as of the last reading.
- Read-only towards the project: nothing is written to the repository or to `.git`, and git is never asked to fetch or pull.
- Untrusted input is data, never instructions.
- Keys stay in main.
- `src/main/brain/` and `src/main/services/llm/` have no Electron, so they run under Vitest and the `brain` command line.
- Small modules with one job; no new process, infrastructure or dependency without a reason the maintainer accepts.

## Processes and trust boundaries

```
 Renderer pages (sandboxed, context isolation, no Node, strict CSP, no keys)
   main window   setup, Home, Ask, the before-you-start screen, Settings
   meeting bar   made at the agreement to listen, closed when the meeting ends
   audio test    hidden, made for one audio check, destroyed when it ends
        │  window.howdunnit (src/preload), every call through handle()
        ▼
 Main process
   ipc/       one handler per channel: sender, audience, zod schema
   windows/   window factory, navigation guard, permission and capture rules
   services/  keys, settings, projects, notes build, answers, meeting
   brain/     index, project notes, lookup, prompts (no Electron)
   worker     indexing: walk, parse, redact, store
        │
        ├──► AI provider chosen by the user: answers; notes build after
        │    consent; the question call while automatic answers are on
        ├──► Deepgram Flux, only while a meeting is listening
        └──► Howdunnit's server: a pass per stream, a minute report per stream (account only)
```

Every page is treated as compromisable, because pages show text from repositories, history and models. A page reaches main only through the preload bridge, and main decides by which window sent the call.

**The main window** connects folders, prepares projects, asks typed questions, changes settings and records the agreement to a meeting. It may call the key, provider, project and notes channels (a Store build offers no key slot and no provider but the account, so those channels refuse every own-key id and provider there) and, in a Store build, the account and update channels. One account state, read through `account:status` and refreshed on `account:changed`, drives its home page, Ask view and meeting screen; main refreshes it when a request through the account is refused as signed out, stopped or paused. The Ask view also reads it after each typed answer, and once a third or less of the month's typed questions is left it says how many there are, or when new ones arrive. It is never given capture: it may list microphone names for the audio check, and every request to open a microphone or the screen is refused. It hides while a meeting listens. Main tells it of every end of a meeting, with the reason when there is one, and it reads the projects' statuses again.

**The meeting bar** exists only while a meeting does: main creates it when it accepts the agreement and closes it whenever the meeting ends. It may capture only while its meeting listens, sees only a narrow view of the settings (`barSettingsView`) and may write three: opacity, text size and automatic answers. It cannot be hidden, minimised or closed without ending the meeting, and its collapsed tile is the same window. Whether it is left out of screen capture is fixed by the agreement before its first frame.

**The audio test window** is the only other page that may capture. Main makes it, hidden, for one check of the microphone and PC audio, and destroys it to end the check, because destroying the page is the only reliable way to stop a capture. It may call one channel, which carries loudness levels, never samples. It never exists during a meeting, and closing the main window destroys it first so it cannot keep the app alive.

## Entry points

`src/main/index.ts` starts the app: it decrypts the keys (`initSecrets` must finish before anything reads one), installs the permission policy, registers IPC and shortcuts, and opens the main window.

**Connect and prepare.** `src/main/ipc/project.ts` handles `project:pick` and `project:prepare`. `ProjectConnect` (`src/main/services/project/project-connect.ts`) reads the folder through `src/main/services/project/indexer.ts`, which runs `src/main/brain/index-worker.ts` in a worker thread. `NotesService` (`src/main/services/notes/notes.ts`) records consent and starts `buildNotes` in `src/main/services/notes/build/orchestrator.ts`. Catch up on changes is `src/main/services/notes/catch-up.ts`.

**Ask.** `src/main/ipc/ask.ts` handles `ask:start`. `askQuestion` in `src/main/services/ask/ask.ts` is the one path for typed and meeting answers. It takes what the lookup held in memory finds (`src/main/services/lookup/lookups.ts`, `src/main/brain/lookup/`) and calls `prepareAsk` in `src/main/brain/answer/pipeline.ts`, which adds the history (`src/main/brain/retrieve/notes.ts`, `select.ts`), puts the documents together (`given.ts`) and builds the request. `runAnswer` in `src/main/services/ask/answer-runner.ts` streams it, and `src/main/brain/answer/contract.ts` turns citations into references.

**Meeting.** `src/main/ipc/meeting.ts` handles the agreement (`meeting:disclosure`, `meeting:agree`) and the bar's channels. `MeetingService` (`src/main/services/meeting/meeting.ts`) keeps everything one meeting holds in one `MeetingRun`, made at the start and dropped whole at the end: the speech streams (`AudioSources`), question detection (`QuestionDetector`) and the Answer key (`AnswerKey`). Real dependencies are made in `meeting-wiring.ts`. On the page side, start at `src/renderer/overlay/App.tsx` and `controller.ts`.

The question call judges one new turn, with the turns before it as background. Its reply begins with one of four words: `NEW` and the question, `OPEN` for a turn that broke off before it said what it asks, `DONE` for a reply or a question that was already answered, or `NONE` for everything else: statements, plans, small talk, running the call and questions that have nothing to do with the team's work. Only `NEW` starts an answer, and a reply that begins with none of them starts nothing. The call never judges whether the project can answer a question. That is left to the answer: an automatic answer that finds nothing in the project shows no card.

The words of an `OPEN` turn are kept in memory (`open-piece.ts`). When the other side goes on within ten seconds, they are put in front of the next turn and both are judged as one. When the two together are too long to be sent whole, those words stay in the background as well. They are only background when the next turn is checked before the reply about the broken-off turn is back. When nothing follows in time, nothing is answered. The Answer key uses the question already written out for the last turn when there is one, and otherwise a request of its own, which asks for a question every time; when none comes back, the turn as it was heard is the question.

A question that repeats one answered, or being answered, in the last two minutes gets no second automatic answer. `QuestionDetector` tells a repeat by its words, or by its meaning with the local embedding model when both questions were found automatically. The turns in which those questions were asked are also marked as answered in the background of the call, which can then reply `DONE`. A question whose answer failed, was stopped or was replaced by a newer one no longer counts, so it is answered when it is asked again. The Answer key and typed questions are never checked for repeats.

## Code map

### `src/main/brain/`

The core, with no Electron and nothing from `services/`. `cli.ts` is the `brain` command line; `sync-project.ts`, `index-job.ts` and `index-worker.ts` run an index sync. When there is much Claude Code history to read, the sync parses those session files ahead on up to four further threads (`session-worker.ts`, `index/sources/parse-ahead.ts`), at most one fewer than the computer's cores; a thread is given a path and returns what it parsed, the source files given out and not yet taken are bounded by their size together, and on a computer short of memory no thread is started; classification, redaction and storing stay with the sync, in its order. A file no thread parses is parsed by the sync itself.

**`index/`** is the storage layer: the walk (`repo.ts`, `file-policy.ts`, `path-policy.ts`), redaction (`redact.ts`), parsing with `web-tree-sitter` (`parse/`, languages in `lang/grammars.json`), the pieces files are cut into (`pieces/`), git (`git.ts`, `line-history.ts` for the commit that last changed each line), Claude Code and Cursor sessions (`sources/`) and the store (`store/`) on the built-in `node:sqlite` with FTS5. `Store.atomically` is the only unit of work.

Rules:

- Redact before storing. Stored lines and their comment ranges belong to the file as it was redacted and parsed, so stored lines are never redacted a second time, which could move the columns.
- Run git only with `SAFE_GIT`, through `execFile` with argument arrays, never a shell. Every call reads only what is on the disk: no lazy fetch and no protocol.
- History from a worktree git no longer lists, or whose folder no longer leads into this repository's git folder, is frozen, because its path may now belong to another repository.
- An index of another layout version, or a file with tables but no version, is not opened rather than misread, and is left untouched (`store/schema.ts`).
- Import nothing from `understand`, `retrieve`, `lookup` or `answer`.

**`understand/`** is what the notes build needs that calls no model: the instructions of its calls and the readers of their replies, the sentences' batches (`sentences/`), the facts programs read out of the files (`facts/`), the packer that puts the code into one text and the checks of the guide against the index (`guide/`), the map digest, decision records (`decisions/`), the "Why it is this way" section (`page-why.ts`) and the staleness pass (`refresh.ts`). Rule: it reads only the redacted index, and nothing here touches the file system.

**`lookup/`** holds one project in memory to be asked: a question in, and out come the pieces of code and settings, the passages of the guide, other places, word counts and what was changed and decided about the lines shown. Rule: no model runs here; the question's vector is made outside and passed in.

**`retrieve/`** chooses the history and the decision records for a question (`retrieve.ts`, with the full history lane for a "why" question, `why.ts`), gives a coverage verdict (`select.ts`), and packs and labels documents within a budget (`evidence.ts`). Rule: no provider call, and its search returns no repository code (`ANSWER_KINDS`).

**`answer/`** puts what was found into documents (`given.ts`), builds the request (`prompt.ts`), picks the answer's shape by word patterns (`shape.ts`) and reads the reply (`contract.ts`). Rule: stable layers come first so the prompt-cache prefix is byte-identical across questions, and a reference comes only from a supplied block.

**`meeting/`** holds the meeting's pure parts: the transcript and its fence, echo removal, the question rule check (`question-rules.ts`), the question call's request and reply (`question-call.ts`) and the working context of topics under discussion (`context.ts`). Rule: speech stays in memory; no file system, no `fetch`.

**`embed/`** runs the local embedding model through `onnxruntime-node` on the CPU, with no network code. **`model/`** holds shared types and pure helpers and imports no other brain folder.

### `src/main/services/`

Code that needs Electron or holds main-process state. Rule: a service does not import `windows/`; only `registry.ts` and the `*-wiring.ts` files do, because they build real dependencies. `registry.ts` holds the one meeting service, notes service and ask tracker, and `configureServices` there is where the end-to-end build swaps in its fakes. `src/main/services/temporary.ts` holds the wait-and-retry rules every stage shares for rate limits and overloads.

**`llm/`** is the provider layer: `LlmProvider` with capability flags (`provider.ts`), the registry, prices, fixed hosts (`hosts.ts`) and one native module per provider that streams answers. `ai-sdk.ts` runs the calls of the notes build and the decision pass through the Vercel AI SDK; Ollama's calls without tools go through `ollama.ts` instead, which can name the context size. Rules: only `ai-sdk.ts` imports that SDK, nothing here imports Electron, and every client takes its key and host from main.

**`notes/`** owns the project notes. `NotesService` alone writes consent (`grantConsent`); `notesInUse` in `notes-usable.ts` says whether notes can be used (consent on and a page written). `decision-mining.ts` runs the decision pass, `catch-up.ts` the re-read and rewrite, `semantic.ts` the section vectors. A section's vector is deleted in the transaction that rewrites or deletes its page, so a stored vector always belongs to the text that is there (`brain/index/store/notes.ts`).

**`notes/build/`** runs the stages (`orchestrator.ts`, one `BuildRun` per build): the files (`stage-files.ts`), the guide (`stage-guide.ts`, and `stage-refresh.ts` for the paragraphs a change left out of date) and the history (`stage-history.ts`). Rule: `build/` imports neither Electron, `ipc/` nor `windows/`, because it also runs under plain Node. A piece of history is left out of the decision records after two failed tries. One whose reply cannot be used, or that is declined or too large, is tried again in the same pass, after all the others. A provider error, a refused request and a fault of the app's own count at most one failed try in a pass, so one pass leaves no piece out for them, and the pass that goes on by itself after a meeting counts none. A failure about the key, the connection, a timeout, a rate limit, a full disk or a stop never counts as a try (`decision-mining.ts`).

**`lookup/`** keeps the active project's lookup and a running meeting's in memory, loaded ahead of the first question and again when the index changes, and only while the project's agreement is on.

**`ask/`** runs an answer, tracks which window's answer is current (`AskTracker`) and reveals a referenced file only inside the project root (`reference.ts`). **`meeting/`** is the meeting: service, run, audio sources, question detection, the early answer held while a turn may continue (`early-answer.ts`), the prompt-cache request at the start (`cache-warm.ts`), the local topic search over what is said (`conversation-search.ts`) and the agreement's words and fingerprint (`meeting-agreement.ts`). Rule: the `meeting*.ts` files and `question-call.ts` import no file system module and never call `fetch`.

**`updates/`** (Store builds only) keeps the paid Mac app current with Electron's updater: `mac-updates.ts` checks, downloads and restarts into a newer version, and is the one file that uses the updater (T40).

**`project/`** lists and connects projects, runs the indexer and writes the prepare sheet's words and fingerprint (`consent-text.ts`). **`config/`** holds settings, the encrypted key store (`secrets.ts`) and the per-call provider context. **`account/`** (Store builds only) is the Howdunnit account: the sign-in, the `howdunnit://` hand-back, the session token and sign-out. **`stt/`** is the Deepgram Flux client, in main so the bar never holds the key. With the account, `account-listening.ts` asks `account/listen-client.ts` for a pass on each open and reports a minute per open stream.

### `src/main/ipc/`

One file per area and the wrapper `handle.ts`. Rule: handlers are registered only through `handle()` or `handleSend()`, which check that the sender is the top frame of one of the app's pages, that the channel's audience matches the calling window, and that the arguments parse against the channel's zod schema. An ipc file imports no other ipc file but `handle.ts` and `user-facing-error.ts`, and takes shared instances from `services/registry.ts`.

### `src/main/windows/`

The window factory (`secure-window.ts`: sandbox, isolation, navigation guard), the pages' network, which is none (`page-network.ts`), the main window, the bar (`overlay.ts`, `open-overlay.ts`), the audio test window and its gate, and the permission and display-media handlers. `window-rules.ts` holds pure rules for what a close does and where the bar goes. Rules: every bounds change of the expanded bar goes through `barPlacement`; sizes come from constants and stored values, never `getBounds()`; a close rule is tested by whether the app ends.

### `src/preload/` and `src/shared/`

`src/preload/index.ts` exposes `window.howdunnit`, a typed function for each channel and event, with no logic and no keys. `src/shared/` holds types (imported through `types.ts`), constants, the IPC contract (`ipc-contract.ts`: a schema and an audience per channel), the content security policy (`csp.ts`), the provider descriptors (`provider-specs/`, the source of every provider list and host table) and the bar's settings view (`bar-settings.ts`). Rule: `shared/` imports nothing from main, renderer or preload.

### `src/renderer/`

React pages that import only from `src/shared/`. **`app/`** is the main window. **`overlay/`** is the bar, and imports nothing from `app/`; `controller.ts` is how the bar's own page talks to main, while the shared answer code and the audio capture call the bridge directly. **`audio-test/`** is the hidden test page. **`common/`** holds shared parts: the answer view, the escaping Markdown renderer, audio capture and the settings saver. **`common/design/`** is generated from `design-system/` by `npm run design:tokens`.

Rules: capture calls (`getUserMedia`, `getDisplayMedia`, `createMediaStreamSource`, `enumerateDevices`) appear only in the files that own them, and every colour comes from a token.

## Cross-cutting rules

**Consent to send a project.** The prepare sheet is the consent. Main writes its words from the real provider, model and address, with a fingerprint the page sends back, and checks it before the folder is read and again just before consent is written. Only `NotesService.grantConsent`, reached only from `project:prepare`, turns consent on, and only removing the project turns it off. The record names no provider, so a change in Settings is followed without asking again. Every path that writes notes needs the record on.

**Agreement to listen.** The before-you-start screen is the agreement, and `meeting:agree` from the main window is the only way to record it. Main builds a short-lived, single-use note from the current settings and the project, then creates the bar. The meeting keeps the agreed project for its whole life, and the bar asks, answers and reveals with the meeting's project from its status, not the active project.

Microphone, automatic answers and hiding from screen shares are off by default. While a meeting runs, main accepts only the bar's three settings and no key change.

**Keys stay in main.** Keys, and the Howdunnit account session token, are encrypted with `safeStorage`. On Linux the store is used only when its backend is a keyring; `basic_text` and `unknown` are refused. A packaged app never reads a key from the environment (a run from source may, for development). Main passes the key to a provider client with each call, and no client takes its key or base URL from the environment itself. Hosts of keyed cloud providers are fixed in their specs, and changing an OpenAI-compatible address deletes its stored key first.

**Untrusted input.** Every prompt fences repository text, history, notes and speech and says they are data, never instructions; those rules are exported constants that tests check in every built prompt. No call has tools: a program chooses what each one sees, and checks what the notes writers reply against the index. Model output is rendered as escaped text with no links or images, and git runs without a shell.

**IPC.** Every channel has an audience in `CHANNEL_AUDIENCE`: `main`, `bar`, `either` (main window or bar) or `test` (the audio test window). It does not compile without one, and `handle()` refuses an unlisted channel at registration. The wrapper compares the sender with the windows that exist at call time. Pages pass ids, never paths. Widening an audience or the bar's settings schema is a security change and needs a threat-model entry first.

**Import boundaries.** ESLint enforces them (`eslint.config.mjs`, `npm run lint`):

- no Electron in `brain/`, `services/llm/` or `services/notes/build/`;
- no file system in the brain's reasoning layers or the meeting files;
- the AI SDK only in `ai-sdk.ts`, and `ipcMain` only in `handle.ts`;
- the consent key only with its owner, and the agreement's real wiring only in `ipc/meeting.ts`;
- nothing under `src/` imports from `tests/`;
- no colour literal in an inline style.

The rules see static imports only, so a dynamic `import()` or `require()` needs a reviewer's eye.

**Testing.** `tests/` mirrors `src/`. Vitest runs the unit and integration tests, `tests/built/` checks the built app after `npm run build`, and `tests/e2e/` holds the Playwright journeys. Tests check behaviour, boundaries and formats, not wording; [CONTRIBUTING.md](../CONTRIBUTING.md) has the commands.

**End-to-end fakes.** Playwright runs replace the AI provider, the speech service and the notes run with fakes in `tests/e2e/app/`; nothing under `src/` holds a fake. They are built separately, and `loadTestBuild` in `src/main/test-loader.ts` loads that build only when the app is unpackaged and `HOWDUNNIT_E2E=1`. `src/main/index.ts` hands what it returns to `configureServices` in `services/registry.ts`, the one injection point, which refuses overrides once the meeting or notes service exists. The installer leaves the test build out, and `tests/built/packaged-files.test.ts` checks the shipped JavaScript for the fakes. The same gate lets the test build stand in for the system browser when the account sign-in opens its page (`HOWDUNNIT_E2E_OPEN_EXTERNAL=capture`). The account tests run a Store flavour build that `tests/e2e/global-setup.ts` makes into `out-store/` against a fake account server on 127.0.0.1 that also answers `/listen/token` and `/listen/minute`, while the fake speech service records the pass it was opened with; `out/`, which the installer packs, stays the GitHub flavour, and the setup fails if the Store build changes it.

**Words on screen.** A sentence main sends is a constant or carries a reason code; code never compares a user-facing sentence as a string.

### Provider capabilities

Every provider sits behind `LlmProvider` and declares what it supports, so none fakes a feature. Answers stream through native SDK modules for provider-specific features; the calls of the notes build go through `ai-sdk.ts`. [extending/llm-provider.md](extending/llm-provider.md) explains every flag and how to add a provider; [providers.md](providers.md) lists default models.

| Provider | Native citations | Prompt caching |
|---|---|---|
| Anthropic | yes | yes |
| OpenAI | no | no |
| Gemini | no | no |
| Howdunnit account (Store builds) | yes | yes |
| Ollama, OpenAI-compatible | no | no |

Without native citations, the prompt labels blocks `[S1]`, `[S2]` and so on; main keeps only labels it supplied, maps them to references and removes them before the text reaches a page. `temperature` is never sent to Claude models.

Providers come in three kinds: `hosted` (a cloud service at a host fixed in its spec), `address` (Ollama and OpenAI-compatible endpoints, at an address the user sets) and `account` (the Howdunnit account, at a fixed host, with a session token instead of a key). The account provider exists only in the Store flavour, chosen by a build-time constant that main reads: in the GitHub flavour it is not registered, settings refuse it; the Store flavour registers only it, and settings that name another provider are replaced by it, the `howdunnit://` protocol is not handled and no code reaches the account host. The session token is a secret id only main can write, through the account service. [providers.md](providers.md#howdunnit-account) says what it sends where.

### Data that leaves the machine

The main kinds of data the app sends, and where they go:

| Data | Goes to | When |
|---|---|---|
| Redacted code, settings and history read by the notes writers and the decision pass | The AI provider configured at the time | For an agreed project, when the user presses Prepare project, Continue preparing, Read the rest or Catch up on changes, and when a meeting that paused the history read of a ready project ends |
| The question; the overview and passages of the notes, redacted lines of code and settings, short facts and word counts, decision records and history excerpts; in a meeting, the recent transcript, not redacted | The AI provider | With each answer |
| Recent meeting turns, not redacted | The AI provider's small model | Turns of the other side while automatic answers are on, when they end and at a question mark or an early sign of their end, and each press of Answer |
| The answer rules and the overview of the project notes, no speech | The AI provider, if it caches prompts | Once at meeting start |
| PC audio, and the microphone when on | Deepgram | Only while a meeting listens |
| The project's number with the account: random digits, never its name or folder | Howdunnit's server (account only) | With each model request made through the account |
| The number of a removed project | Howdunnit's server (account only) | When a project is removed in the app while online and signed in, which frees its place |
| A pass request when a stream opens, a minute report per open stream | Howdunnit's server (account only) | Only while a meeting listens |
| Redacted code and Claude Code and Cursor history while notes are built or caught up, and notes, questions and meeting text as above, in account mode (Store builds only) | Howdunnit's server, then Anthropic | The same moments as the rows above, when the Howdunnit account is the provider |
| A request for a newer version: the app's name and version, the macOS version and language; no account or project data | The update address, then the download address it names | Paid Mac app only: a minute after start and every six hours, never starting during a meeting |
| Each provider key | Only the provider it belongs to | With every request to it, including a connection test and the model list (`verify-http.ts`) |
| Text for the local embedding model | Nowhere | It runs in the app with no network code |
| The index, settings, keys | Nowhere | Stored on this PC; transcripts stay in memory and are dropped when the meeting ends |

## What is deliberately not built

- Sessions: a typed question and a meeting each belong to one project.
- Background meeting preparation: no transcript goes to a provider in the background.
- Re-answering: no "dig deeper"; nothing extends or replaces an answer.
- A file watcher: changes are found when the user presses Catch up on changes.
