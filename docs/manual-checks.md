# Release verification

Run these checks by hand on the exact release tag, after the release workflow has made its draft. They cover what the automated suite cannot: a real install, real audio and real meeting apps. [Releasing](releasing.md) has the automated steps.

## Check the release tag

Start with a clean Windows account or VM and a synthetic project. Record the outcome, tag, date, Windows and Node versions, and the provider used.

- **Install.** Follow the [README](../README.md#install-on-windows). Check the Start Menu shortcut and the uninstall entry in Windows Settings. Set up an answer provider and finish setup with **Skip for now** on the transcription step.
- **First answer.** Prepare the [Billing Sample](getting-started.md#try-the-sample-project-first). Ask one question about behaviour and one about a decision, and use **Sources** to show a file in its folder. Ask one question the sample cannot answer and check that the answer invents nothing.
- **Cursor chats.** Use a synthetic project with Cursor chats for its folder. Prepare it, check that its card counts the chats with the Claude Code history, and ask a question one of the chats answers. On a project prepared with the earlier version, press **Catch up on changes** and check that the card says how many Cursor chats were added, and that the line is gone after the next catch-up. Check that Cursor still opens its chats afterwards.
- **Restart.** Restart the app and check that the project, the provider key and the settings are still there. Before claiming that upgrades work, repeat this after updating from the earlier version.
- **Uninstall and reinstall.** Uninstall through Windows Settings. Check that the app and shortcut are gone and that settings, keys and project indexes remain in `%APPDATA%\howdunnit`. Reinstall on the same account and check that the app opens its data.
- **Meeting.** With a real Deepgram key (or, in a Store build, the Howdunnit account) and a test call everyone has agreed to, check the audio, a heard question and an answer with sources. Try PC audio alone, then with the microphone on. Check that the bar's dot follows the audio sources and that capture stops when you press **End**.
- **First use by someone new.** Ask someone who has not used Howdunnit to follow the README, and note where they get stuck.

## Screen sharing

Use a synthetic project and a second participant who has agreed. In Teams, Meet and Zoom, share the full display with **Hide the meeting bar from screen shares** off, then on, in separate meetings, and look at the expanded bar and the collapsed tile from the receiving side. For window-only shares, record which window was shared and whether the result fits that mode; a window share may leave out the bar even with the switch off. Record the app version, Windows version, share mode, switch value and result. If a capture method ignores Windows capture exclusion, record that as a limitation rather than claiming protection.