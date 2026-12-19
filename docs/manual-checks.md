# Release verification

Run these checks by hand on the exact release tag, after the release workflow has made its draft. They cover what the automated suite cannot: a real install, real audio and real meeting apps. [Releasing](releasing.md) has the automated steps.

## Check the release tag

Run this list on each system the release packs: Windows below, then [Linux](#linux) and [macOS](#macos), which change only the steps listed there. Start with a clean account or VM and a synthetic project. Record the outcome, tag, date, operating system and Node versions, and the provider used.

- **Install.** Follow the [README](../README.md#windows). Check the Start Menu shortcut and the uninstall entry in Windows Settings. Set up an answer provider and finish setup with **Skip for now** on the transcription step.
- **First answer.** Prepare the [Billing Sample](getting-started.md#try-the-sample-project-first). Ask one question about behaviour and one about a decision, and use **Sources** to show a file in its folder. Ask one question the sample cannot answer and check that the answer invents nothing.
- **Cursor chats.** Use a synthetic project with Cursor chats for its folder. Prepare it, check that its card counts the chats with the Claude Code history, and ask a question one of the chats answers. On a project prepared with the earlier version, press **Catch up on changes** and check that the card says how many Cursor chats were added, and that the line is gone after the next catch-up. Check that Cursor still opens its chats afterwards.
- **Restart.** Restart the app and check that the project, the provider key and the settings are still there. Before claiming that upgrades work, repeat this after updating from the earlier version.
- **Uninstall and reinstall.** Uninstall through Windows Settings. Check that the app and shortcut are gone and that settings, keys and project indexes remain in `%APPDATA%\howdunnit`. Reinstall on the same account and check that the app opens its data.
- **Meeting.** With a real Deepgram key (or, in a Store build, the Howdunnit account) and a test call everyone has agreed to, check the audio, a heard question and an answer with sources. Try PC audio alone, then with the microphone on. Check that the bar's dot follows the audio sources and that capture stops when you press **End**.
- **First use by someone new.** Ask someone who has not used Howdunnit to follow the README, and note where they get stuck.

## Screen sharing

Use a synthetic project and a second participant who has agreed. In Teams, Meet and Zoom, share the full display with **Hide the meeting bar from screen shares** off, then on, in separate meetings, and look at the expanded bar and the collapsed tile from the receiving side. For window-only shares, record which window was shared and whether the result fits that mode; a window share may leave out the bar even with the switch off. Record the app version, Windows version, share mode, switch value and result. If a capture method ignores Windows capture exclusion, record that as a limitation rather than claiming protection.

## Linux

Use a desktop session, on Debian or Ubuntu for the deb and on another distribution for the AppImage, with a keyring running (GNOME Keyring or KWallet). Do the Windows list with these changes.

- **Install.** Follow the [README](../README.md#linux). Check that the app is in the application menu and opens from it. On Debian and Ubuntu, check that setup asked for sudo and that `sudo apt remove howdunnit` removes the app; elsewhere, that deleting the AppImage and the `.desktop` file does.
- **Audio check.** Under **Check your audio**, select **Test audio** while the computer plays sound. Check that PC audio is heard, on PulseAudio and on PipeWire. Switch the microphone on and check that its level moves.
- **Keys.** Save a key, restart the app and check that it is still set. With no keyring running, check that the app says the key was not saved.
- **Meeting.** Start a meeting with the bar over a full-screen app, on X11 and on Wayland, and check that the bar stays on top. Press the Answer shortcut and check that it forms a question. Check that the **Start a meeting** screen says hiding the bar from screen shares is not available.

## macOS

Use an Apple Silicon Mac on macOS 14.2 or later. Do the Windows list with these changes.

- **Install.** Follow the [README](../README.md#macos). Check that `howdunnit.app` is in `~/Applications`. The first open may be refused: check that Control-click, **Open** works, as [the README](../README.md#open-an-unsigned-mac-build) says.
- **Audio check.** Select **Test audio** the first time and check that macOS asks whether howdunnit may record system audio. Allow it and check that Mac audio is heard. On a second macOS account, refuse it, then start a meeting and check that it runs without Mac audio and that typed questions still work.
- **Microphone.** Switch the microphone on and check that macOS asks for microphone access the first time.
- **Meeting.** Start a meeting with the bar over a full-screen app and check that it stays on top. Press the Answer shortcut (`Cmd+Shift+Space`) and check that it forms a question.
- **Screen sharing.** Repeat the [screen sharing](#screen-sharing) check on a Mac. The promise there is partial: a capture that uses ScreenCaptureKit can still include the bar, so record which share modes hide it.
- **Keys and updates.** Save a key and restart the app. Check that it is still set. Then update from the previous release and check that the first launch shows the Keychain prompt for "howdunnit Safe Storage", that **Always Allow** keeps the key, and that a second launch does not ask again.
