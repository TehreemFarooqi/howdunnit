<h1 align="center">
  <img src="design-system/assets/Logo/mark-green.svg" alt="" width="72" height="72"><br>
  howdunnit
</h1>

<p align="center"><strong><em>You dunnit. Now for the how.</em></strong></p>

<p align="center">
  <a href="https://github.com/TehreemFarooqi/howdunnit/actions/workflows/ci.yml"><img alt="CI on main" src="https://github.com/TehreemFarooqi/howdunnit/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/TehreemFarooqi/howdunnit/releases"><img alt="GitHub releases" src="https://img.shields.io/badge/GitHub-releases-C6DE3E?style=flat-square&amp;labelColor=1C1E20"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-C6DE3E?style=flat-square&amp;labelColor=1C1E20"></a>
  <img alt="Windows 10 and 11, x64 or arm64" src="https://img.shields.io/badge/Windows-10%20%7C%2011%2C%20x64%20or%20arm64-9AA0A6?style=flat-square&amp;labelColor=1C1E20">
</p>

<p align="center">
  <a href="#see-it-in-action">See it in action</a> ·
  <a href="#install-on-windows">Install on Windows</a> ·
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
  <img src="docs/media/live-meeting.png" width="860" alt="The meeting bar hears 'So if someone signs up on the fifteenth of the month, what do they pay?' and shows the answer, 3.5 seconds later, with the source files it came from.">
</p>

Tell participants before transcribing a call and obtain any required consent. Use AI assistance where permitted. [Meeting setup](docs/getting-started.md#meetings) · [Responsible use](ETHICS.md)

### Explore a technical detail

Type a question about how a feature works or why a decision was made. Get an answer from the project notes and history, with source references when available.

<p align="center">
  <img src="docs/media/demo.png" width="860" alt="Howdunnit answers a typed question about why the sample billing service moved its queue from Redis to Postgres, with sources.">
</p>

## Install on Windows

**0.3.0** installs from source on Windows 10 or 11 (x64 or arm64). You’ll need [Git](https://git-scm.com/downloads) and [Node.js 24](https://nodejs.org/dist/latest-v24.x/), version 24.22.1 or later. Node 25 and newer are refused, because Electron 45 runs on Node 24.

In PowerShell, run these one at a time, and stop if one fails:

```powershell
git clone https://github.com/TehreemFarooqi/howdunnit
cd howdunnit
git checkout v0.3.0
npm ci
npm run setup
```

If PowerShell blocks scripts, use `npm.cmd` in place of `npm`. Setup builds a local, unsigned installer for the architecture of the Node you run it with, then installs it. On an Arm PC, install the ARM64 build of Node to get the native arm64 app; `node -p "process.arch"` shows which one you have. Open Howdunnit from the Start Menu after installation.

**Update** from the clone with `git fetch --tags`, `git checkout <new version tag>`, `npm ci`, `npm run setup`. **Uninstall** from Windows Settings. App data remains in `%APPDATA%\howdunnit`. [Setup and data removal](docs/getting-started.md#update-or-uninstall)

## Try the sample project

Run `npm run sample` in the clone to create **Howdunnit Billing Sample**, a fictional service with its own Git history. Choose an [answer provider](docs/providers.md), connect the sample, then select **Prepare project**. Once it’s ready, ask **“Why did we move off Redis?”** [Sample walkthrough](docs/getting-started.md#try-the-sample-project-first)

For live meetings, add a [Deepgram](https://deepgram.com/pricing) key. Deepgram offers new accounts $200 in free credit for transcription, with no card required. Your answer provider bills separately. [Meeting setup](docs/getting-started.md#meetings)

## Data and costs

The build you install from source has no account, telemetry or backend of its own. The project index and project notes are stored on your PC. You choose the answer provider and pay it directly.

- **Prepare:** Project files and development history are redacted before being sent to your chosen provider. Redaction can miss secrets. There is no spending cap; the app estimates costs when rates are known, and you can stop and resume preparation.
- **Ask:** Questions, relevant project notes and history go to the answer provider. For local-only typed Q&A, use Ollama running on your PC.
- **Meetings:** System audio and the microphone, if enabled, go to Deepgram. Recent speech can also go to the answer provider. Questions and meeting speech are not redacted.

Changing your answer provider also changes where existing projects send data. Check that you have permission to share it. [Privacy and consent](docs/privacy-and-consent.md) · [Provider costs](docs/providers.md#costs)

## How well it answers

- **48 of 61** typed questions about two real projects were answered correctly from the project notes alone, and **59** correctly or in part. None went unanswered.
- **113 of 122** questions people asked in recordings of 8 real meetings were picked up (93 percent).
- **3 to 4 seconds** until an answer starts, in the recorded demos.

[How it was measured, and the full results](docs/experiments.md)

## Known limitations

- Answers can be wrong or incomplete. Check the cited sources before relying on important details.
- Project notes reflect the last preparation. After editing the repo, select **Catch up on changes**.
- Git history includes commit messages and changed file names, not diffs. Information found only in a README or runbook can be missed.
- Cursor chats are matched to a project by their folder. A chat opened in a multi-root or remote workspace is not used.
- The app currently supports Windows 10 and 11 (x64 or arm64). See the [roadmap](docs/roadmap.md) for planned features.

## How it works

Preparing a project indexes the repo and its history on your PC. Then the app's writer, using your answer provider's model, reads the code and writes project notes: a page for each thing the system does.

When you ask, a local lookup picks the matching pages and history without calling any provider, and one streamed call writes the answer. In a meeting, the speech is transcribed and the question written out first. The details are in the [architecture](docs/architecture.md).

## Help and contributing

[Report a bug or request a feature](https://github.com/TehreemFarooqi/howdunnit/issues/new/choose) · [Roadmap](docs/roadmap.md) · [Contribute](CONTRIBUTING.md) · [Responsible use](ETHICS.md) · [Report a vulnerability privately](SECURITY.md)

[MIT](LICENSE). Howdunnit began as a fork of [Unseen](https://github.com/repowise-dev/unseen), which provided the overlay and model-provider plumbing. See the [third-party notices](THIRD_PARTY_NOTICES.md).

Howdunnit was developed in a private repository; the public history starts at 0.1.0.
