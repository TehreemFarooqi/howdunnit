# Contributing to Howdunnit

Thanks for helping. Check [open issues](https://github.com/TehreemFarooqi/howdunnit/issues) before starting work. For a larger change, open an issue first so we can agree on the approach.

## Set up

Use Windows 10 or 11 (x64 or arm64), Linux (x64 or arm64) or macOS 14.2 or later on Apple Silicon, with Git and Node 24. CI uses the exact version in `.nvmrc` (24.22.1, the Node inside Electron 45); any Node 24 from 24.22.1 works locally, and `npm ci` refuses an older Node or Node 25 and newer. In a terminal (PowerShell on Windows):

```bash
git clone https://github.com/TehreemFarooqi/howdunnit
cd howdunnit
npm ci
npm run dev
```

`npm run sample` makes the synthetic Billing Sample project used in the docs and the demo. `npm run setup` builds the app and installs it for your user, as the README does. For test keys during development, copy `.env.example` to `.env`; it is read only by an unpackaged app, and keys stored in Settings take precedence.

The `allowScripts` list in `package.json` turns off every dependency's install script, because none is needed to build or run the app on Windows, Linux or macOS. If a package ever needs one, allow it there and give the reason in the commit.

### Windows quirks

- Open the checkout with an uppercase drive letter (`D:\code\howdunnit`, not `d:\code\howdunnit`). With a lowercase one, Vitest loads itself twice and every test file fails with "Cannot read properties of undefined (reading 'config')".
- If your shell sets `ELECTRON_RUN_AS_NODE` (VS Code extensions and agent shells can), unset it before `npm run dev` or `npm run design:icon`; otherwise Electron runs as plain Node.

## Before you open a pull request

Write a failing test first for a change in behaviour, then make it pass. Run one test file with `npx vitest run tests/<area>/<file>.test.ts`. Before each commit, run:

```powershell
npm run typecheck
npm run lint
npm run format:check
npm test
npm run build
npm run test:built
```

Run `npm run test:e2e` (after `npm run build`) when your change touches an app flow (it first builds the Store flavour into `out-store/`, beside `out/`, for the account tests, and fails if that build wrote into `out/`), and `npm run check:licenses` when dependencies change. CI runs the same checks on Windows, Linux and macOS runners, x64 and Arm, plays real sound through the app on Linux and macOS, packs on each system, and installs the app with `npm run setup` on macOS, Ubuntu and Fedora and opens it.

Keep the pull request focused and say how you verified it. Test fixtures are synthetic. Keep keys, transcripts and private project data out of commits and reports. Ask in an issue before adding a dependency or a provider integration. Packages whose output ships or whose API we call directly (the AI SDK, the tokenizer, onnxruntime, tree-sitter) are pinned to exact versions; the rest take compatible updates (`^`).

## Tests

Tests run code. `tests/main`, `tests/renderer`, `tests/shared` and `tests/scripts` mirror `src/` and `scripts/`, so the test of `src/main/services/notes/catch-up.ts` is `tests/main/services/notes/catch-up.test.ts`. `tests/built` checks the built app and `tests/e2e` holds the Playwright tests; both need a build first. A test that needs a temp folder takes it from `tempDir` in `tests/helpers/temp.ts`.

No test reads the source as text. The rules about which code may import or call what (layer boundaries, IPC handlers only through `handle()`, audio capture only in the files that own it, no file access or `fetch` in the meeting files, no colour literal in a component's `style`) are ESLint rules in `eslint.config.mjs`, so `npm run lint` enforces them.

Test behaviour, not wording: a test may find a button by its role and name, but it does not pin sentences, prompt text, markup or decorative styles. See [Testing in AGENTS.md](AGENTS.md#testing).

## Find your way around

- `src/main/` holds the index, retrieval, provider calls and desktop services.
- `src/preload/`, `src/shared/` and `src/renderer/` hold the IPC bridge, the contracts and the UI.
- `design-system/` holds the source tokens, component stylesheet and SVG assets the app's styles are generated from.
- `scripts/` holds setup, the sample project, notices, licence and package checks; the `.d.mts` files type the `.mjs` scripts for the tests.

The [architecture](docs/architecture.md) has the code map and [AGENTS.md](AGENTS.md) the repository rules.

## UI changes

Reuse the React components and CSS classes in `src/renderer/common/`. Every colour, space, radius and typeface comes from a token in `src/renderer/common/design/tokens.css`; a literal colour breaks one of the two themes. Check both themes, keyboard navigation and focus states.

For shared token or component style changes, edit `design-system/tokens.json` or `design-system/components/bundle.css` and run `npm run design:tokens`. Do not hand-edit the generated CSS; CI fails when it differs from its sources. If the app icon changes, run `npm run design:icon`. App-specific styles live in `src/renderer/common/design/base.css`.

Green (`--safelight`) is the accent: the focus ring, ticks and the hover line of text links, used as a fill, stroke or ring and never as a text colour. Red (`--marker`) is for error text and the cross beside it, and for the illustration on the empty Home; never for a button or a fill. `src/renderer/app/app.css` has no bare element selectors; style an element through its own class.

## How this project is built

Howdunnit is written with Claude Code. Every change passes the checks in this guide and is reviewed by the maintainer before it lands.

## Using AI tools

AI tools are welcome. Say in the pull request that you used one and what for. You must understand what you submit, have run it, and be able to explain it in review. Trim what the tool wrote: comments that repeat the code, tests that cannot fail and changes nobody asked for.

Report vulnerabilities [privately](SECURITY.md) and follow the [code of conduct](CODE_OF_CONDUCT.md).
