<h1 align="center">
  <img src="design-system/assets/Logo/mark-green.svg" alt="" width="72" height="72"><br>
  howdunnit
</h1>

<p align="center"><strong><em>You dunnit. Now for the how.</em></strong></p>

<p align="center">
  <a href="https://github.com/TehreemFarooqi/howdunnit/actions/workflows/ci.yml"><img alt="CI on main" src="https://github.com/TehreemFarooqi/howdunnit/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/TehreemFarooqi/howdunnit/releases"><img alt="GitHub releases" src="https://img.shields.io/badge/GitHub-releases-C6DE3E?style=flat-square&amp;labelColor=1C1E20"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-C6DE3E?style=flat-square&amp;labelColor=1C1E20"></a>
  <img alt="Windows, Linux, and macOS on Apple Silicon" src="https://img.shields.io/badge/Windows%20%7C%20Linux%20%7C%20macOS%20arm64-9AA0A6?style=flat-square&amp;labelColor=1C1E20">
</p>

<p align="center">
  <a href="#see-it-in-action">See it in action</a> ·
  <a href="#install">Install</a> ·
  <a href="#try-the-sample-project">Try the sample</a> ·
  <a href="docs/README.md">Docs</a>
</p>

Every codebase has a story. How things work, why certain decisions were made, what changed along the way. And when you're building at AI speed, there's a lot to keep track of.

Howdunnit is an open-source meeting sidekick that answers technical questions about your project during live meetings, with sources, right in a floating overlay. It builds its understanding beforehand from your code, Git history and Claude Code and Cursor conversations, so answers arrive in seconds without waiting for a coding agent to explore your repo.

Connect a repo, prepare it once, and *Catch up on changes* to keep its understanding up to date as your project evolves.

## See it in action

### Reference your project during a call

Start a meeting from your prepared project. Ask about what was just said or enable auto-answer to pick up questions from the conversation. Refer to the answer and its sources without switching away from the call.

<p align="center">
  <img src="docs/media/live-meeting.png" width="860" alt="The meeting bar hears 'So if someone signs up on the fifteenth of the month, what do they pay?' and shows the answer with the source files it came from.">
</p>

Tell participants before transcribing a call and obtain any required consent. Use AI assistance where permitted. [Meeting setup](docs/getting-started.md#meetings) · [Responsible use](ETHICS.md)

### Explore a technical detail

Type a question about how a feature works or why a decision was made. Get an answer from the project's code, notes and history, with source references when available.

<p align="center">
  <img src="docs/media/demo.png" width="860" alt="Howdunnit answers a typed question about why the sample billing service moved its queue from Redis to Postgres, with sources.">
</p>

## Install

**0.5.0** installs from source. You’ll need [Git](https://git-scm.com/downloads) and [Node.js 24](https://nodejs.org/dist/latest-v24.x/), version 24.22.1 or later. Node 25 and newer are refused, because Electron 45 runs on Node 24.

`npm run setup` builds an unsigned package on your computer and installs it for your user. The one exception is Debian and Ubuntu, where it installs a system package. It does not sign the Windows installer, notarize the macOS app, or sign the Linux AppImage. It does not publish to Homebrew, apt, or any other package manager, and it does not auto-update. Running it again replaces the previous install.

### Windows

Windows 10 or 11, x64 or arm64. In PowerShell, run these one at a time, and stop if one fails:

```powershell
git clone https://github.com/TehreemFarooqi/howdunnit
cd howdunnit
git checkout v0.5.0
npm ci
npm run setup
```

If PowerShell blocks scripts, use `npm.cmd` in place of `npm`. Setup builds a local installer for the architecture of the Node you run it with, then installs it. On an Arm PC, install the ARM64 build of Node to get the native arm64 app; `node -p "process.arch"` shows which one you have. Open Howdunnit from the Start Menu after installation.

**Update** from the clone with `git fetch --tags`, `git checkout <new version tag>`, `npm ci`, `npm run setup`. **Uninstall** from Windows Settings. App data remains in `%APPDATA%\howdunnit`.

### Linux

x64 or arm64. In a terminal:

```bash
git clone https://github.com/TehreemFarooqi/howdunnit
cd howdunnit
git checkout v0.5.0
npm ci
npm run setup
```

On Debian and Ubuntu, and systems based on them, setup packs a deb and installs it with `sudo apt-get install`, so it asks for your password. The package adds the AppArmor profile that keeps the sandbox on. On other distributions, setup packs an AppImage and copies it to `~/.local/bin/howdunnit.AppImage`. It also writes `~/.local/share/applications/howdunnit.desktop`. The AppImage uses a runtime that does not need `libfuse2`. Either way, open Howdunnit from the application menu after installation.

PC audio is what the computer plays on its default output. It goes through PulseAudio, or PipeWire with its PulseAudio service, which is the default on current Ubuntu and Fedora. On a Wayland session the app restarts itself under XWayland so the meeting bar can stay above other windows; that needs XWayland, which standard Wayland desktops have. Keys are encrypted with a desktop keyring (GNOME Keyring or KWallet). Without one, Howdunnit does not save a key and says so.

**Update** from the clone with `git fetch --tags`, `git checkout <new version tag>`, `npm ci`, `npm run setup`. **Uninstall** a deb with `sudo apt remove howdunnit`, or an AppImage by deleting `~/.local/bin/howdunnit.AppImage` and `~/.local/share/applications/howdunnit.desktop`. App data remains in `$XDG_CONFIG_HOME/howdunnit`, or `~/.config/howdunnit` when that variable is unset.

### macOS

Apple Silicon (arm64) only, on macOS 14.2 or later. Intel Macs are not supported, and an older macOS cannot open the app. `node -p "process.arch"` must print `arm64` before you run setup.

```bash
git clone https://github.com/TehreemFarooqi/howdunnit
cd howdunnit
git checkout v0.5.0
npm ci
npm run setup
```

Setup packs the app and copies `howdunnit.app` to `~/Applications`. Open it from Applications. macOS may ask you to confirm an unsigned app the first time it opens.

Mac audio is what the Mac plays on its default output. The first time Howdunnit opens it, in the audio check or in a meeting, macOS asks whether howdunnit may record system audio. If the microphone is switched on, macOS asks for microphone access the first time too. If you refused either, turn it back on in **System Settings → Privacy & Security**. Keys are encrypted with your login Keychain.

**Update** from the clone with `git fetch --tags`, `git checkout <new version tag>`, `npm ci`, `npm run setup`. After an update, the first launch shows a macOS prompt saying howdunnit wants to use the "howdunnit Safe Storage" item in your keychain, and asks for your login keychain password. Choose **Always Allow** to keep your saved keys and stop the prompt until the next update. A fresh install does not show it.

**Uninstall** by moving `~/Applications/howdunnit.app` to the Trash. App data remains in `~/Library/Application Support/howdunnit`.

[Setup and data removal](docs/getting-started.md#update-or-uninstall)

## Open an unsigned Mac build

The Mac package is an unsigned disk image and zip for Apple silicon (arm64) only. Intel Macs are not supported. The package names macOS 14.2 as its minimum. Gatekeeper blocks an unsigned app that came from another computer until you allow it.

1. Open the `.dmg` and drag howdunnit to Applications, or unzip the `.zip`.
2. The first open is refused. Control-click howdunnit, choose **Open**, then **Open**. If that choice is not offered, open **System Settings → Privacy & Security** and choose **Open Anyway**.

Allowing the app is your choice. It does not change what the app sends.

## Try the sample project

Run `npm run sample` in the clone to create **Howdunnit Billing Sample**, a fictional service with its own Git history. Choose an [answer provider](docs/providers.md), connect the sample, then select **Prepare project**. Once it’s ready, ask **“Why did we move off Redis?”** [Sample walkthrough](docs/getting-started.md#try-the-sample-project-first)

For live meetings, add a [Deepgram](https://deepgram.com/pricing) key. Deepgram offers new accounts $200 in free credit for transcription, with no card required. Your answer provider bills separately. [Meeting setup](docs/getting-started.md#meetings)

## Data and costs

The build you install from source has no account, telemetry or backend of its own. The project index and project notes are stored on your PC. You choose the answer provider and pay it directly.

- **Prepare:** Your project's code, settings and development history are redacted before being sent to your chosen provider. Redaction can miss secrets. There is no spending cap. The prepare sheet says who bills you and gives a typical time, and your provider's bill is the real figure. You can stop and resume preparation.
- **Ask:** Your question goes to the answer provider as you typed it, with redacted lines of code and settings that fit it, the project notes that fit it and history excerpts. For local-only typed Q&A, use Ollama running on your PC.
- **Meetings:** System audio and the microphone, if enabled, go to Deepgram. Recent speech can also go to the answer provider. Questions and meeting speech are not redacted.

Changing your answer provider also changes where existing projects send data. Check that you have permission to share it. [Privacy and consent](docs/privacy-and-consent.md) · [Provider costs](docs/providers.md#costs)

## How well it answers

- **67 of 84** questions about six projects were answered in full, most of them from recorded meetings, and **79** in full or in part.
- **113 of 122** questions people asked in recordings of 8 real meetings were picked up (93 percent).
- **3.6 to 4.6 seconds** from the last sound of a spoken question to the first words of its answer, for 7 questions in one staged meeting.

[How it was measured, and the full results](docs/experiments.md)

## Known limitations

- Answers can be wrong or incomplete. Check the cited sources before relying on important details.
- Project notes and the code sent with a question are as of the last reading. After editing the repo, select **Catch up on changes**.
- A project prepared with 0.4.0 or earlier has to be removed and connected again.
- Git history includes commit messages and changed file names, not diffs. Information found only in a README or runbook can be missed.
- Cursor chats are matched to a project by their folder. A chat opened in a multi-root or remote workspace is not used.
- Howdunnit runs on Windows 10 and 11 (x64 or arm64), Linux (x64 or arm64), and macOS 14.2 or later on Apple Silicon (arm64). Intel Macs are not supported. The app asks the operating system for PC audio on all three, and hiding the meeting bar from screen shares is not available on Linux. The package setup builds is unsigned. An unsigned Mac app from another computer stays blocked until Gatekeeper is allowed to open it. See the [roadmap](docs/roadmap.md) for planned features.

## How it works

Preparing a project indexes the repo and its history on your PC. A small model from your answer provider then writes a sentence about each place in the code that decides something, and the notes model reads the code and writes the project notes: the whole system first, then one page for each thing it does.

When you ask, a program on your PC picks the notes, the lines of code and the history that fit, without calling any provider, and one streamed call writes the answer. In a meeting, the speech is transcribed and the question written out first. The details are in the [architecture](docs/architecture.md).

## Help and contributing

[Report a bug or request a feature](https://github.com/TehreemFarooqi/howdunnit/issues/new/choose) · [Roadmap](docs/roadmap.md) · [Contribute](CONTRIBUTING.md) · [Responsible use](ETHICS.md) · [Report a vulnerability privately](SECURITY.md)

[MIT](LICENSE). Howdunnit began as a fork of [Unseen](https://github.com/repowise-dev/unseen), which provided the overlay and model-provider plumbing. See the [third-party notices](THIRD_PARTY_NOTICES.md).

Howdunnit was developed in a private repository; the public history starts at 0.1.0.
