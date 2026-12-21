# Architecture

How Howdunnit is put together: the pieces, how a question becomes an answer, where the trust boundaries are and where to start reading. Details live in the code. [threat-model.md](threat-model.md) lists the risks and their controls, [privacy-and-consent.md](privacy-and-consent.md) says what is sent where, and [AGENTS.md](../AGENTS.md) holds the rules for changing the code.

## What it is

Howdunnit is a desktop app for Windows, Linux and macOS, built with Electron and TypeScript. You connect a local repository you built with Claude Code or Cursor, and it answers questions about that project, typed or heard live in a meeting. Answers come from project notes a model wrote ahead of time, from the project's commit messages and Claude Code and Cursor conversations, and from decision records read out of them.

## How an answer is made

Connecting a folder indexes it on this PC, with no model and no network. A worker thread walks the project's files (git's own list in a git repository), skips secret files and prose documentation, redacts secrets, parses code with tree-sitter and stores symbols, imports, calls and text chunks in one SQLite file per project, with full-text search. It also stores the history: commit messages with the names of the files they touched (never a diff), and the Claude Code sessions and memory notes and the Cursor chats recorded for the folder.

Preparing the project writes the project notes once, after the user agrees on the prepare sheet. A model on the user's own provider reads the index through read-only tools and writes a map of the project's functionalities, one page per functionality, a settings page and a system page that explains the whole. Decision records are mined from code comments, commit messages and conversations, and each is kept only when a quote found in its source backs it.

A question needs no model to find its material. A local lookup picks pages, or their best sections when the notes are too large to send whole, by keyword match fused with a small embedding model on the CPU, and adds decision records and history excerpts. When nothing matches, the answer is `NOT_FOUND` with no call. Otherwise one streamed call to the user's provider writes the answer, and every reference shown comes from a block the app supplied.

In a meeting, the meeting bar (the small always-on-top window) captures the PC's audio (and the microphone, if switched on) and sends frames to the main process (main), which streams them to Deepgram Flux (with the user's key, or, with the account, with a short-lived pass from Howdunnit's server for each stream). A local rule check reads each finished turn of the other side. With automatic answers on, a small model call writes a possible question out in full, and it goes down the same answer path. The Answer button and shortcut do the same for the turn just heard.

```
 Connect folder ──► index (worker thread, no network)
                     code: files, symbols, imports, calls, chunks   (redacted, FTS5)
                     history: commit messages + file names, Claude Code and Cursor sessions

 Prepare (consent) ─► notes build on the user's provider, read-only tools
                     map ► decisions from comments and commits
                     ► pages (+ settings page) ► system page = ready
                     ► decisions from conversations

 Question ──────────► local lookup, no model call
   typed, or            pages or best sections (keywords + local embeddings)
   heard and            decision records, history excerpts
   written out          nothing found ► NOT_FOUND
                     ► one streamed answer call ► references from supplied blocks

 Meeting: PC audio (+ mic) ► main ► Deepgram Flux ► turns
          turn ► rule check ► question call (small model) ► Question
```

## Principles

- Local first, bring your own key: the app talks only to the AI provider the user chose and, in a meeting, to Deepgram; in account mode the meeting's speech goes to Deepgram with a pass from the Howdunnit account server. No telemetry. The GitHub build has no account and no backend; only a Store build can sign in to a Howdunnit account (see Provider capabilities).
- Models read before the question; at question time there is a local lookup and one answer call, and an answer, once given, is final.
- No repository code is looked up at answer time; answers come from pages, decision records and history.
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

**The main window** connects folders, prepares projects, asks typed questions, changes settings and records the agreement to a meeting. It may call the key, provider, project and notes channels (a Store build offers no key slot and no provider but the account, so those channels refuse every own-key id and provider there) and, in a Store build, the account channels. One account state, read through `account:status` and refreshed on `account:changed`, drives its home page, Ask view and meeting screen; main refreshes it when a request through the account is refused as signed out, stopped or paused. It is never given capture: it may list microphone names for the audio check, and every request to open a microphone or the screen is refused. It hides while a meeting listens.

**The meeting bar** exists only while a meeting does: main creates it when it accepts the agreement and closes it whenever the meeting ends. It may capture only while its meeting listens, sees only a narrow view of the settings (`barSettingsView`) and may write three: opacity, text size and automatic answers. It cannot be hidden, minimised or closed without ending the meeting, and its collapsed tile is the same window. Whether it is left out of screen capture is fixed by the agreement before its first frame.

**The audio test window** is the only other page that may capture. Main makes it, hidden, for one check of the microphone and PC audio, and destroys it to end the check, because destroying the page is the only reliable way to stop a capture. It may call one channel, which carries loudness levels, never samples. It never exists during a meeting, and closing the main window destroys it first so it cannot keep the app alive.

## Entry points

`src/main/index.ts` starts the app: it decrypts the keys (`initSecrets` must finish before anything reads one), installs the permission policy, registers IPC and shortcuts, and opens the main window.

**Connect and prepare.** `src/main/ipc/project.ts` handles `project:pick` and `project:prepare`. `ProjectConnect` (`src/main/services/project/project-connect.ts`) reads the folder through `src/main/services/project/indexer.ts`, which runs `src/main/brain/index-worker.ts` in a worker thread. `NotesService` (`src/main/services/notes/notes.ts`) records consent and starts `buildNotes` in `src/main/services/notes/build/orchestrator.ts`. Catch up on changes is `src/main/services/notes/catch-up.ts`.

**Ask.** `src/main/ipc/ask.ts` handles `ask:start`. `askQuestion` in `src/main/services/ask/ask.ts` is the one path for typed and meeting answers. It calls `prepareAsk` in `src/main/brain/answer/pipeline.ts`, which runs the lookup (`src/main/brain/retrieve/notes.ts`, `select.ts`) and builds the request. `runAnswer` in `src/main/services/ask/answer-runner.ts` streams it, and `src/main/brain/answer/contract.ts` turns citations into references.

**Meeting.** `src/main/ipc/meeting.ts` handles the agreement (`meeting:disclosure`, `meeting:agree`) and the bar's channels. `MeetingService` (`src/main/services/meeting/meeting.ts`) keeps everything one meeting holds in one `MeetingRun`, made at the start and dropped whole at the end: the speech streams (`AudioSources`), question detection (`QuestionDetector`) and the Answer key (`AnswerKey`). Real dependencies are made in `meeting-wiring.ts`. On the page side, start at `src/renderer/overlay/App.tsx` and `controller.ts`.

The question call never judges whether a turn is about the project. That is left to the answer: an automatic answer that finds nothing in the notes shows no card.

## Code map

### `src/main/brain/`

The core, with no Electron and nothing from `services/`. `cli.ts` is the `brain` command line; `sync-project.ts`, `index-job.ts` and `index-worker.ts` run an index sync.

**`index/`** is the storage layer: the walk (`repo.ts`, `file-policy.ts`, `path-policy.ts`), redaction (`redact.ts`), parsing with `web-tree-sitter` (`parse/`, languages in `lang/grammars.json`), git (`git.ts`), Claude Code and Cursor sessions (`sources/`) and the store (`store/`) on the built-in `node:sqlite` with FTS5. `Store.atomically` is the only unit of work.

Rules:

- Redact before storing. Stored lines and their comment ranges belong to the file as it was redacted and parsed, so stored lines are never redacted a second time, which could move the columns.
- Run git only with `SAFE_GIT`, through `execFile` with argument arrays, never a shell.
- History from a worktree git no longer lists is frozen, because its path may now belong to another repository.
- An index of another layout version, or a file with tables but no version, is not opened rather than misread, and is left untouched (`store/schema.ts`).
- Import nothing from `understand`, `retrieve` or `answer`.

**`understand/`** is what the notes build needs that calls no model: the writers' read-only tools (`tools.ts`) and briefs (`prompts.ts`), the map, the code handed to a writer in the order it runs (`flow-code.ts`), page assembly (`page-text.ts`, `settings-page.ts`, `system-page.ts`), the "Why it is this way" section (`page-why.ts`), decision records (`decisions/`) and the staleness pass (`refresh.ts`). Rule: tools read only the redacted index through its file table, and nothing here touches the file system.

**`retrieve/`** is the lookup. `select.ts` chooses pages or sections and gives a coverage verdict; `retrieve.ts` searches history, with the full history lane for a "why" question (`why.ts`) and a small supplement otherwise; `evidence.ts` packs and labels documents within a budget. Rule: no provider call and no repository code (`ANSWER_KINDS`).

**`answer/`** builds the request (`prompt.ts`), picks the answer's shape by word patterns (`shape.ts`) and reads the reply (`contract.ts`). Rule: stable layers come first so the prompt-cache prefix is byte-identical across questions, and a reference comes only from a supplied block.

**`meeting/`** holds the meeting's pure parts: the transcript and its fence, echo removal, the question rule check (`question-rules.ts`), the question call's request and reply (`question-call.ts`) and the working context of topics under discussion (`context.ts`). Rule: speech stays in memory; no file system, no `fetch`.

**`embed/`** runs the local embedding model through `onnxruntime-node` on the CPU, with no network code. **`model/`** holds shared types and pure helpers and imports no other brain folder.

### `src/main/services/`

Code that needs Electron or holds main-process state. Rule: a service does not import `windows/`; only `registry.ts` and the `*-wiring.ts` files do, because they build real dependencies. `registry.ts` holds the one meeting service, notes service and ask tracker, and `configureServices` there is where the end-to-end build swaps in its fakes. `src/main/services/temporary.ts` holds the wait-and-retry rules every stage shares for rate limits and overloads.

**`llm/`** is the provider layer: `LlmProvider` with capability flags (`provider.ts`), the registry, prices, fixed hosts (`hosts.ts`) and one native module per provider that streams answers. `ai-sdk.ts` runs the agent loops of the notes build and the decision pass through the Vercel AI SDK. Rules: only `ai-sdk.ts` imports that SDK, nothing here imports Electron, and every client takes its key and host from main.

**`notes/`** owns the project notes. `NotesService` alone writes consent (`grantConsent`); `notesInUse` in `notes-usable.ts` says whether notes can be used (consent on and a page written). `decision-mining.ts` runs the decision pass, `catch-up.ts` the re-read and rewrite, `semantic.ts` the section vectors. A section's vector is deleted in the transaction that rewrites or deletes its page, so a stored vector always belongs to the text that is there (`brain/index/store/notes.ts`).

**`notes/build/`** runs the stages in order (`orchestrator.ts`, one `BuildRun` per build, pages side by side in `page-pool.ts`). Rule: `build/` imports neither Electron, `ipc/` nor `windows/`, because it also runs under plain Node. A failure about the key, the connection or the build never counts as a failed try for a piece of history, so a wrong key or an outage leaves no piece out of the decision records (`decision-mining.ts`).

**`ask/`** runs an answer, tracks which window's answer is current (`AskTracker`) and reveals a referenced file only inside the project root (`reference.ts`). **`meeting/`** is the meeting: service, run, audio sources, question detection, the early answer held while a turn may continue (`early-answer.ts`), the prompt-cache request at the start (`cache-warm.ts`), the local topic search over what is said (`conversation-search.ts`) and the agreement's words and fingerprint (`meeting-agreement.ts`). Rule: the `meeting*.ts` files and `question-call.ts` import no file system module and never call `fetch`.

**`project/`** lists and connects projects, runs the indexer and writes the prepare sheet's words and fingerprint (`consent-text.ts`). **`config/`** holds settings, the encrypted key store (`secrets.ts`) and the per-call provider context. **`account/`** (Store builds only) is the Howdunnit account: the sign-in, the `howdunnit://` hand-back, the session token and sign-out. **`stt/`** is the Deepgram Flux client, in main so the bar never holds the key. With the account, `account-listening.ts` asks `account/listen-client.ts` for a pass on each open and reports a minute per open stream.

### `src/main/ipc/`

One file per area and the wrapper `handle.ts`. Rule: handlers are registered only through `handle()` or `handleSend()`, which check that the sender is the top frame of one of the app's pages, that the channel's audience matches the calling window, and that the arguments parse against the channel's zod schema. An ipc file imports no other ipc file but `handle.ts` and `user-facing-error.ts`, and takes shared instances from `services/registry.ts`.

### `src/main/windows/`

The window factory (`secure-window.ts`: sandbox, isolation, navigation guard), the main window, the bar (`overlay.ts`, `open-overlay.ts`), the audio test window and its gate, and the permission and display-media handlers. `window-rules.ts` holds pure rules for what a close does and where the bar goes. Rules: every bounds change of the expanded bar goes through `barPlacement`; sizes come from constants and stored values, never `getBounds()`; a close rule is tested by whether the app ends.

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

**Untrusted input.** Every prompt fences repository text, history, notes and speech and says they are data, never instructions; those rules are exported constants that tests check in every built prompt. The answer call has no tools, the notes writers have only read-only tools over the redacted index, model output is rendered as escaped text with no links or images, and git runs without a shell.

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

Every provider sits behind `LlmProvider` and declares what it supports, so none fakes a feature. Answers stream through native SDK modules for provider-specific features; agent loops go through `ai-sdk.ts`. [extending/llm-provider.md](extending/llm-provider.md) explains every flag and how to add a provider; [providers.md](providers.md) lists default models.

| Provider | Native citations | Prompt caching | Tool use (notes) |
|---|---|---|---|
| Anthropic | yes | yes | yes |
| OpenAI | no | no | yes |
| Gemini | no | no | yes |
| Howdunnit account (Store builds) | yes | yes | yes |
| Ollama, OpenAI-compatible | no | no | per model |

Without native citations, the prompt labels blocks `[S1]`, `[S2]` and so on; main keeps only labels it supplied, maps them to references and removes them before the text reaches a page. A model without tool support cannot write notes. `temperature` is never sent to Claude models.

Providers come in three kinds: `hosted` (a cloud service at a host fixed in its spec), `address` (Ollama and OpenAI-compatible endpoints, at an address the user sets) and `account` (the Howdunnit account, at a fixed host, with a session token instead of a key). The account provider exists only in the Store flavour, chosen by a build-time constant that main reads: in the GitHub flavour it is not registered, settings refuse it; the Store flavour registers only it, and settings that name another provider are replaced by it, the `howdunnit://` protocol is not handled and no code reaches the account host. The session token is a secret id only main can write, through the account service. [providers.md](providers.md#howdunnit-account) says what it sends where.

### Data that leaves the machine

| Data | Goes to | When |
|---|---|---|
| Redacted files and history read by the notes writers and the decision pass | The AI provider configured at the time | For an agreed project, when the user presses Prepare project, Continue preparing or Catch up on changes |
| The question, the notes chosen for it, redacted decision records and history excerpts; in a meeting, the recent transcript, not redacted | The AI provider | With each answer |
| Recent meeting turns, not redacted | The AI provider's small model | Each finished turn of the other side while automatic answers are on, and each press of Answer |
| The answer rules and project notes, no speech | The AI provider, if it caches prompts | Once at meeting start |
| PC audio, and the microphone when on | Deepgram | Only while a meeting listens |
| A pass request when a stream opens, a minute report per open stream | Howdunnit's server (account only) | Only while a meeting listens |
| Redacted code and Claude Code and Cursor history while notes are built or caught up, and notes, questions and meeting text as above, in account mode (Store builds only) | Howdunnit's server, then Anthropic | The same moments as the rows above, when the Howdunnit account is the provider |
| Each provider key | Only the provider it belongs to | With every request to it, including a connection test and the model list (`verify-http.ts`) |
| Text for the local embedding model | Nowhere | It runs in the app with no network code |
| The index, settings, keys | Nowhere | Stored on this PC; transcripts stay in memory and are dropped when the meeting ends |

## What is deliberately not built

- Sessions: a typed question and a meeting each belong to one project.
- Background meeting preparation: no transcript goes to a provider in the background.
- Re-answering: no "dig deeper"; nothing extends or replaces an answer.
- A file watcher: changes are found when the user presses Catch up on changes.
- The code graph at question time: the index stores import and call edges and a PageRank per file, but the lookup does not use them ([evaluation notes](experiments.md)).
