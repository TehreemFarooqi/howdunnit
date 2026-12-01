# Roadmap

Howdunnit 0.1.0 answers typed questions about a project and questions heard live in meetings, on Windows. These are the improvements planned next.

## Top priority

These come first, right after the launch, in this order.

1. **32-bit Windows.** An installer for 32-bit (x86) Windows.
2. **A signed installer.** A downloadable, signed `.exe` on the releases page, so installing no longer means building from source.
3. **History from other coding assistants.** Read the conversations of coding assistants besides Claude Code.
4. **Use your coding tool's subscription.** Answer and prepare through the subscription of an AI coding tool you already pay for, instead of an API key.
5. **Other operating systems.** macOS and Linux.

## Planned next

Feedback will set the order of everything below.

### Meetings

- **More setups.** Check loopback audio, microphones and screen sharing across more Windows audio setups, meeting apps and share modes.
- **More speech-to-text choices.** Other providers such as ElevenLabs, and a model that runs on your PC so audio need not leave it.

### Privacy and data

- **Project exclusions (`.ignorit`).** Leave files and folders out of indexing, preparation and answers without changing `.gitignore`, and decide how exclusions apply to history and to data already indexed.
- **Leave out Claude Code history.** Let you prepare and answer from a project without its Claude Code sessions.
- **Allowed providers per project.** Let a sensitive project use only providers or endpoints you approve.
- **Transcript redaction.** Redact sensitive text before meeting speech goes to the answer provider. Audio would still reach the transcription provider.
- **Local Q&A.** Simpler Ollama setup, and a clear list of features that still need an outside service.

### Project notes and answers

- **Live catch-up.** Refresh the affected project notes as the code changes, also during meetings.
- **Recent changes first.** Weigh recently changed parts of the project higher when they matter to a question.
- **Fresh code.** Read the current code when the project notes are out of date, without treating old notes as current.
- **Current or historical.** Say in an answer which facts are current, possibly out of date, or history.
- **Decisions over time.** Answer what was decided as of a date or release, what replaced it and why, and tell past behaviour from current code.
- **Answers you can check quickly.** Better source references, and an explicit note of missing evidence instead of a guess.
- **Evaluate answers on your own project.** A documented command that takes your questions about a prepared project and writes the answers with their sources to a file you can grade, with an optional model judge.
- **Preparing for a discussion.** Revisit the features and decisions behind a review or demo, and show gaps in the project notes.
- **More documentation sources.** Use feedback to choose which documentation sources to support next.

### Costs

- **Spending limits.** Set an estimated budget for preparing a project. The build pauses at a safe point, keeps its pages and resumes when you choose. Calls already in flight may still be charged.

If you have a use case that should shape these priorities, [share it in a feature request](https://github.com/TehreemFarooqi/howdunnit/issues/new/choose).
