# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use GitHub's private vulnerability reporting instead: **Report a vulnerability** under this repository's Security tab, or <https://github.com/TehreemFarooqi/howdunnit/security/advisories/new>. We aim to respond within a week.

Describe the problem and how to reproduce it with a synthetic project. Do not include private code, Claude Code or Cursor transcripts, meeting recordings, keys or project names.

## Supported versions

The latest 0.5.x release.

## What to report

Report any failure of these protections:

- Keys are encrypted with the operating system's key store through Electron safeStorage (Windows DPAPI, the login Keychain on macOS, a desktop keyring on Linux), and the app's pages never receive one. The same holds for the Howdunnit account session token of a Store build, which is sent only to the account server. The GitHub build has no account and never contacts that server.
- Project files, Claude Code and Cursor history and meeting speech are untrusted data. A source under an answer is shown in its folder only after Howdunnit checks that it is inside the project.
- Preparing a project and listening to a meeting each need their own agreement. The audio check stays on your PC. In a meeting, audio goes to Deepgram and the transcript stays in memory until the meeting ends.

For example: traffic to a provider you did not choose, a window reaching what it should not, a key in plain text, a transcript written to disk, or a bar that shows in a capture that respects Windows capture exclusion while **Hide the meeting bar from screen shares** is on. [Privacy and consent](docs/privacy-and-consent.md) describes the data flows and [the threat model](docs/threat-model.md) the controls.

## Known dependency advisories

- **minimatch and glob in the packaging toolchain.** electron-builder uses affected versions with file patterns from this repository. They are development dependencies and do not ship in the app. [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249), [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4), [GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g)
- **tar in the packaging toolchain.** electron-builder and node-gyp use tar 7, which has open advisories about unpacking crafted archives; the fixed line is tar 8, which they do not accept yet. Here tar only unpacks the archives these two tools download for themselves (packaging tools and Node headers). It is a development dependency and does not ship in the app. [GHSA-4pf9-5fpx-xmr6](https://github.com/advisories/GHSA-4pf9-5fpx-xmr6) and related
- **semver in the build and test tools.** semver before 7.8.6 (and 6.3.2 on the 6.x line) can take a long time to parse a crafted version range. electron-builder's app-builder-lib requires semver ~7.7.3, which has no fixed release; the other affected copies belong to build and test tools too. They parse version ranges from this repository and its dependencies. They are development dependencies and do not ship in the app. [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)
