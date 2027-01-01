# Privacy and consent

Howdunnit keeps the project index and the project notes on your PC. The GitHub build has no telemetry, account or server of its own: it talks only to the providers you choose, which have their own terms and retention policies; check them.

A Store build answers through a Howdunnit account instead, and has no providers of your own; see [Howdunnit account](#howdunnit-account).

| Action | What goes to a provider |
|---|---|
| Connect a project folder | Nothing. |
| **Prepare project** | Redacted code, settings and history to your answer provider. |
| **Ask a question** | Your question as typed, redacted lines of the project's code and settings that fit it, the project notes that fit it, and redacted history excerpts, to your answer provider. |
| **Start meeting** | PC audio (and your microphone, if on) to Deepgram. Questions, with recent speech and the same project material as for a typed question, to your answer provider. With auto-answer on, what others say also goes there. With a Howdunnit account, Howdunnit's server gives each audio stream a short-lived pass and counts the minutes; the audio itself still goes straight to Deepgram. |
| **Test audio** | Nothing. The check runs on your PC and stops after 30 seconds. |

## Preparing a project

Nothing is sent about a project until you agree on its prepare sheet. Pressing **Prepare project** there is the agreement to send its redacted code, settings and history to the provider the sheet names, all of it once while the project is prepared and the parts that fit with each question. It is the only way to turn the project notes on, and the agreement always covers all of this. Cancel, Escape or closing the sheet reads nothing, sends nothing and records no agreement, though the folder stays on the project list.

Howdunnit reads the code and the settings in the folder, the local Git commit messages, the names of the files each commit changed and which commit last changed each line, and the Claude Code sessions and Cursor chats for the folder. It opens Cursor's own files read-only and never changes them. It keeps no Git diffs and reads no remotes. Files that hold keys or passwords by their names, such as `.env` files, key and credential files and files named for passwords or secrets, are never read. Decisions are looked for in the history and in rationale comments in the code, and a short record of each is stored on your PC with the project notes. Redaction removes common key and password formats before anything is stored or sent. It can miss unusual secrets.

A project is always prepared in full, with no limit on what the build spends. It runs until it is done or you press **Stop**. The app shows no dollar amount: the sheet says who bills you and gives a typical time. Your provider's bill is the real figure. [Provider costs](providers.md#costs)

When the provider declines or refuses a request, or finds it too large, the same redacted material may be sent to it again in smaller requests.

Howdunnit checks the provider, the model that writes the notes and the endpoint when you press **Prepare project**, and again after reading the folder. If any of them changed in between, nothing is sent; press **Prepare project** again to see the new destination.

Once recorded, the agreement belongs to the project, not to one provider. If you later change the provider, model or endpoint in Settings, the new one is used for builds, catch-ups and answers without asking again. **Settings → Answers** says so in one line when you change the provider or its address, or start replacing its key. Check that you are allowed to send the project's data to the new destination.

A build that is running when the provider changes stops before its next request and keeps what is already written; **Continue preparing**, or **Read the rest** where only history is left, carries on with the new provider.

A meeting stops a preparation too. If the project was ready and history was left to read, the reading of the history goes on by itself when the meeting ends, under the same agreement, unless you pressed **Stop**, quit or restarted the app meanwhile. Nothing else is sent by itself: pages still to be written wait for you.

Nothing is rewritten on its own when the project changes. **Catch up on changes** reads the folder again and, under the agreement you gave, sends the changed and new files, and rewrites the paragraphs of the notes that rest on changed files, sending the other files those paragraphs rest on with them. It also reads and sends the commits and conversations that are new since the preparation, and history a preparation left unread. When more than two paragraphs in five are out of date, the notes are written anew and all the code and settings are sent again.

## Questions

Your typed question goes to the answer provider exactly as you typed it, without redaction. With it go, all redacted: the overview of the project notes and the passages that fit the question; pieces of the project's code and settings that fit it, each with its path and line numbers; short descriptions of other places that fit; how often the question's words occur in the project, with the lines themselves where a word stands on few of them; and history excerpts, a few with any question and more when it asks why something was built a certain way, among them the commits that last changed the lines sent. Lines of test files are not sent. A program on your PC chooses all of this, with no model and no server taking part, and there is a fixed limit on how much goes. A typed question includes no meeting transcript.

Matching a question to the code and the notes, by words and by meaning, runs on your PC. Nothing leaves your PC only when the answer provider is Ollama running on this PC; a remote Ollama or an OpenAI-compatible endpoint receives everything listed above over the network.

## Meetings

**Start meeting** is offered only for a project whose project notes can be used, and the meeting is for the project whose card you pressed. Before every meeting, the **Start a meeting** screen shows three switches, **Listen to my microphone in meetings**, **Answer questions without being asked** and **Hide the meeting bar from screen shares**, all off until you turn them on. Howdunnit remembers your choice. Under the switches, a short map says where each thing goes:

| Where | What |
|---|---|
| To Deepgram | Your PC audio, and your microphone if you switch it on (at the start or during the meeting), to turn speech into text. Each audio stream opts out of Deepgram's Model Improvement Program, so Deepgram keeps the audio only as long as it takes to transcribe it and does not use it to train models. With the Howdunnit account, Howdunnit's server gives each audio stream a short-lived pass and counts the minutes; the audio goes from this PC straight to Deepgram. |
| To your answer provider | Each question you ask, or that is answered for you, with the last part of the meeting and the lines of code, the notes and the history that fit it. With auto-answer on, or from when you switch it on during the meeting, also what others say, as it is heard, to find questions, with the turns just before it; your own words are among them when your microphone is on. When the provider caches prompts and a model is set, the overview of the project notes is also sent once when listening starts, before anyone speaks. With the Howdunnit account, the screen names Anthropic (Claude), through Howdunnit. |
| Kept by Howdunnit | No audio and no transcript. |

When the answer provider is at an address you typed that is not this PC, the answer-provider row names its host and port. When the address is this PC, it says the provider is on this PC. Whether it runs here is decided from the address, never from the provider's name.

Pressing **Start meeting** on that screen is your agreement to listen, and no audio is sent before it. The agreement names the project, and the meeting's answers use that project until the meeting ends. A meeting cannot start while a settings or key change is still being saved.

PC audio is everything your computer plays on its default output, including other apps and notifications. On a Mac, the first time Howdunnit opens it, macOS asks whether howdunnit may record system audio; the microphone has its own macOS permission. The microphone is a second stream. During the meeting, the bar switches each source and auto-answer on or off at once; switching a source off stops its capture and its stream. A dot on the bar and on its collapsed tile shows while a source is on, and the bar says **Paused** when none is. If the connection to Deepgram is lost, Howdunnit opens it again for up to a minute, for the same meeting and under the same agreement, and the bar says it is reconnecting; what is said in that gap is not kept or sent to the new connection. After a long sleep of the computer the meeting ends instead.

When Howdunnit has heard no words from either side for 15 minutes, and you have asked no question and pressed no source's control in that time, it pauses the meeting; while your microphone is not listening it waits 30 minutes, because your own talking is then not heard. It switches off the sources that were listening, stops the capture of both, so the microphone's light goes out, and closes their streams. Nothing is captured or sent to Deepgram, and Howdunnit asks the answer provider nothing by itself. **Go on listening** on the bar switches the same sources on again; a source you had switched off, or that had failed, stays off. A meeting paused for an hour ends, counted from when it paused, or from your last question or press since. A meeting also ends when the computer has slept for more than five minutes while a source listens or the meeting is paused.

While a meeting runs, Settings shows only the bar's look and auto-answer, and Howdunnit refuses any other change of settings or keys until the meeting ends. Deepgram is the only transcription service. The transcript lives in memory and is dropped when the meeting ends.

**Auto-answer** acts only on what the other side says (the PC audio), never on your microphone. Howdunnit drops turns made only of common small-talk phrases (greetings, thanks, "can you hear me") and very short turns on your PC. Each remaining turn (at most its last 150 words) goes to the answer provider with the five turns before it from both sides (at most the last 400 characters of each) and a mark on those whose question was answered in the last two minutes, so it can write a new question out, or decide that the turn asks nothing, was already answered or broke off. The words of a turn that broke off are kept in memory and sent again in front of what the other side says next, if that begins within ten seconds; those next words are then sent even when they are short or small talk. A question that repeats one from the last two minutes is not answered again by itself; that is decided on your PC.

Auto-answer may start before a turn has ended, at a question mark or another early sign of its end, and may start again when the speaker goes on. If the answer provider, its address or its model changes, auto-answer pauses for the rest of the meeting.

Pressing **Answer** uses the question already written out for the last turn when there is one. Otherwise it sends the last six turns and up to three questions answered in the last two minutes, and asks for a question in every case. If that call fails or is slow, the last turn is used as it was heard. An answer, pressed or automatic, sends the question and the last part of the conversation (4,000 characters by default) to the answer provider. Automatic answers appear without a key press.

Meeting text is sent as it was heard, without redaction, and Howdunnit stores and logs none of it. The one request a caching provider gets when listening starts holds the answer rules and the overview of the project notes, and no meeting speech.

Tell the people in the meeting that an assistant is listening, and get any consent your workplace and jurisdiction require. See [responsible use](../ETHICS.md).

### Screen sharing

The **Hide the meeting bar from screen shares** switch decides whether Howdunnit asks the operating system to leave the bar out of screen captures. It is off by default, and it is offered on Windows and macOS. Switched on, the bar and its collapsed tile are left out of captures that respect Windows capture exclusion. On macOS this is partial: a capture that uses ScreenCaptureKit can still include the bar. Linux gives apps no way to ask for it, so the switch is not offered and the **Start a meeting** screen says hiding is not available.

That is not a guarantee against every capture method, and what viewers see also depends on whether you share a screen or a window.

You choose on the **Start a meeting** screen or in **Settings → Meetings**, and the choice holds for the whole meeting. The main window is never excluded from capture, and it can appear in a share if it is on screen.

## Howdunnit account

The Howdunnit account provider exists only in Store builds, and a Store build offers no other: it has no key fields and no provider list, and it takes no key of your own at all (the key channels refuse every key). The GitHub build has no account and never contacts Howdunnit's server.

Every project a Store build prepares says on its prepare sheet that Anthropic (Claude), through Howdunnit, gets its code, settings, commit messages and Claude Code and Cursor chats to write the notes, and each question with the parts of the project it needs. The before-you-start screen of a meeting says that meeting audio goes to Deepgram, and that questions go to Anthropic (Claude), through Howdunnit. Your project agreement stays as it is.

The prepare sheet says the cost is included in your Howdunnit account, with no figure. The prepare sheet's stale check and the meeting's agreement are bound to the provider, so a sheet or a meeting agreement made for another provider is not accepted for the account.

What passes through the server: when notes are built or caught up, the redacted code and settings and the Claude Code and Cursor history the build reads, and the notes written from them; with a question, the question itself and the redacted lines of code and settings, the project notes and the history excerpts that go with it; the recent meeting text sent with an answer; and the heard-question call. The server does not redact it. The server keeps what your account has used of its plan. It does not keep questions, notes, answers, transcripts, audio or request and response bodies, except an answer you rate: it is kept with its question and your rating for 90 days. For the account itself it keeps your email, your name and picture as GitHub or Google gave them, and how you signed in. The sign-in session you open in the browser also keeps the IP address and the browser (user agent) it was opened from, for as long as the session lasts (30 days after its last use), and the server counts requests to its sign-in routes by IP address to limit abuse. It never stores the tokens GitHub or Google issue.

Meeting audio never passes through Howdunnit's server, and the listening requests below carry no audio and no transcript (the meeting text sent with answers is listed above). A Store build's meeting needs no Deepgram key: the app asks Howdunnit's server for a short-lived pass for each audio stream (the PC audio, and the microphone when it is on), and the audio goes from your PC straight to Deepgram with that pass. Once a minute, for each open stream, the app tells the server the stream is still open. The server keeps which account asked, a meeting number the app makes up, which stream, when, and the minutes reported, which count against your account's monthly meeting minutes. By the same records the server knows when another meeting has been started with your account, and ends the older one.

The home page, the Ask view and the meeting screen read the account state from the main process (the same read as Settings: your email and whether the account is active, stopped, paused or unreachable) so that they can say you are signed out or the account is stopped, and the Ask view reads it again after each typed answer to say when few typed questions are left; nothing more is sent anywhere for it. When a request through the account is refused as signed out, main reads that state once to find out whether the server still accepts the session.

The app names each project to the server by 32 random hexadecimal digits that it makes for it, never by its name or folder, and keeps them with the project on your PC. Removing a project in the app while you are online and signed in tells the server that number, so that the project's place in your plan is free again. Removed while offline or signed out, the place stays taken until you free it on your account page at howdunnit.com.

In a Store build, **Privacy** on the prepare sheet, on the **Start a meeting** screen and in **Settings → About** opens the website's privacy page in your browser. It sends no token and works signed out.

Signing in, pasting a sign-in code, and signing out are refused while a meeting runs. Signing out deletes the session on your PC and asks the server to end it; the PC does not wait long for the server's answer.

## Removing local data

There is no switch that turns the project notes off. To remove them, choose **Remove project** in the project card's menu. It deletes the project's index from your PC, and with it the project notes and the agreement. Your project folder and your Claude Code and Cursor history are not touched.

Keys and the Howdunnit session token are stored encrypted with the operating system's key store: Windows DPAPI, the login Keychain on macOS, or a desktop keyring on Linux. See [data layout](data-layout.md) for the app's files and [the architecture](architecture.md) for the technical data flow.
