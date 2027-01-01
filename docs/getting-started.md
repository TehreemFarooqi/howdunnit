# Getting started

[Install Howdunnit](../README.md#install), then open it from the Start Menu on Windows, the application menu on Linux, or Applications on macOS.

## First-time setup

A Store build opens on a first page that looks like the empty home page, with the film strip, and has **Create account** and **Sign in**, and nothing else: the Store build answers through the Howdunnit account alone, with no key of your own. **Create account** and **Sign in** open the same sign-in page in your browser, and the page reads as sign-up for **Create account**. The sign-in panel then appears on the same page in place of the buttons, with a small **Back** link. Once you are signed in, the app goes to the home page, where **Connect a project** is; there is no Transcription step on this path: meetings use the account for speech, which Deepgram turns into text. The build installed from GitHub opens on the same first page, with the same heading, and shows the answers provider's fields (provider, key, model, **Test connection** and **Next**) in place of the account buttons; it has no account and never contacts Howdunnit's server. Both builds say the same one-line summary under the heading of what Howdunnit does; the prepare sheet says what is read and where it goes. On the first page the logo is not a control, and focus starts on the page heading.

In a Store build every screen follows the state of the Howdunnit account. Signed out, whatever the cause (you signed out, the app was restarted, or the server ended the session), the home page with no project is this same first page, and signing in there leads to the empty home page. With projects, the list stays and a banner says you are signed out, with **Sign in**, which signs in on the home page itself; **Connect new project** and the cards grey what needs answers (each says why, and the banner is the reason **Connect new project** points at), and the Ask view and the before-you-start screen of a meeting say the same with the same **Sign in**. A stopped account shows a banner with **Sign out**, and Settings → Answers says the same, with the same button; a paused service or an account that cannot be reached shows a banner with **Try again**. The home page reads the account when it is shown and each time the account changes.

1. **Answers.** Choose a provider, enter its key if it needs one, then press **Test connection** and **Next**. Save a key with **Save** or Enter before you test it, and type a server address in full, starting with `http://` or `https://`. With Ollama, choose a model your endpoint has. [Providers](providers.md) lists the options.
   - **Howdunnit account (Store builds only).** The build installed from GitHub has no account and uses your own keys. In a Store build, select **Create account** or **Sign in** on the first page (in Settings → Answers, select **Sign in**). Your browser opens the sign-in page. While the panel waits, a small green dot moves beside "Finish signing in in your browser.", **Open the sign-in page again** is a link, and **Paste code** with **Use code** appears. When the browser finishes, the app takes the link back; if this window does not pick it up, paste the code from the page and select **Use code**. A code the server refuses, a failed server, a replaced sign-in or a sign-in that timed out ends that sign-in: the panel says why, the dot and **Paste code** go, and **Sign in** (**Create account** when you chose that) starts a new one. Focus stays on the button you pressed or moves to the control that takes its place. Once you are signed in, setup goes to the home page. A stopped account stays on the first page with "Your Howdunnit account has been stopped." and **Sign out**. A paused service or an account that cannot be reached still finishes setup and goes to the home page, where its banner says so. There is no key to enter and no connection test. Signing in, pasting a code and signing out are not possible while a meeting runs. [Howdunnit account](providers.md#howdunnit-account)
2. **Transcription.** With your own keys, for live meetings, enter a Deepgram key, press **Test connection**, then **Finish**. For typed questions only, choose **Skip for now**.

## Try the sample project first

In the cloned `howdunnit` folder, run:

```bash
npm run sample
```

This creates **Howdunnit Billing Sample** in a `howdunnit-sample` folder beside the clone. On Home, select **Connect a project** (or **Connect new project** if Home already lists projects), choose that folder, read the sheet, and select **Prepare project**. Preparing uses the provider you set up and may cost money. [Provider costs](providers.md#costs)

![The prepare sheet shows what Howdunnit reads and what it sends to the answer provider.](media/prepare.png)

When the card says **Ready**, select **Ask a question**.

| Ask | What to check |
|---|---|
| How is proration calculated? | The billing code counts calendar days. Look at `src/invoice.ts`. |
| Why did we move off Redis? | The Git history explains how jobs could disappear from the queue and why the queue moved to Postgres. |
| What is our GDPR data retention period? | The sample has no retention policy. Howdunnit should say so rather than invent one. |

![Howdunnit explains proration and lists the source files beneath the answer.](media/answer.png)

Under **Sources** are the code files behind the answer, including the files a cited page or decision record was written from. Select one to show it in its folder and check the answer against it.

## Use your own project

Select **Connect new project**, choose a folder, read the sheet and select **Prepare project**. Preparing has no spending cap. The sheet says who bills you for the build and gives a typical time; your provider's bill is the real figure. The card shows progress and the time left, and no dollar amount. **Stop** keeps the pages already written, and **Continue preparing** picks up where the build left off, also after a restart.

After you change the code, **Catch up on changes** rewrites the paragraphs of the notes that rest on changed files, writes what is missing, and reads any history a preparation left unread. A card that is **Ready** and says the history was not read to the end can answer already; it says why where Howdunnit knows, and **Read the rest** reads what is left. While that reading runs, the card says the project can be used and counts the pieces. Pieces that could not be read after two tries are counted on the card and are not tried again until they change. **Remove project**, in the card's menu, deletes the project's index, project notes and agreement from your PC. [Privacy and consent](privacy-and-consent.md) says what each action sends.

## Meetings

### Before the call

1. On a prepared project's card, choose **Start meeting**. With your own keys and no Deepgram key, Howdunnit opens **Settings → Transcription** first; save and test the key, then choose **Back to the meeting**.
2. The **Start a meeting** screen lists what goes to which provider. It has **Listen to my microphone in meetings** and **Answer questions without being asked**, both off to start. On Windows and macOS it also has **Hide the meeting bar from screen shares**, off to start. On Linux that switch is not shown. Howdunnit remembers your choice.
3. Optionally select **Test audio** under **Check your audio**. Listen for the chime and, with the microphone on, speak to check its level. The check sends no audio anywhere.
4. Tell the other people on the call that an assistant is listening, get any consent your workplace and jurisdiction require, and make sure AI assistance is allowed. Then press **Start meeting**. [Meeting privacy](privacy-and-consent.md#meetings) · [Responsible use](../ETHICS.md)

### During the call

- **Auto-answer** listens only to the other people on the call, heard through your PC audio, never to your microphone. When one of their turns asks something, Howdunnit writes the question out, with the turns before it as background, and answers it. A turn that breaks off is normally joined to what they say next, if that begins within ten seconds. A question that was just answered is not answered again by itself; press **Answer** if you want it again. PC audio is what the computer plays on its default output (Mac audio on a Mac). On Linux it goes through PulseAudio, or PipeWire with its PulseAudio service. On a Mac, macOS asks whether howdunnit may record system audio the first time it opens. If you refuse, the meeting keeps running without that source.
- **Answer** (`Ctrl+Shift+Space` by default, `Cmd+Shift+Space` on a Mac) forms a question from the last six turns even when the last one was not a question. Use it for your own questions or anything auto-answer skipped, or type a question on the bar.
- The bar switches the PC audio, the microphone and **Auto answer** on and off. A dot on the bar and on its collapsed tile shows that a source is on; with every source off the bar says **Paused**.
- After 15 minutes without anyone speaking or a question from you, or after 30 while your microphone is not listening, since your own talking is then not heard, Howdunnit switches off the sources that were listening and says so on the bar. Press **Go on listening** to switch the same ones on again. Typed questions and **Answer** work meanwhile. A meeting left paused for an hour ends; a question starts the hour again.
- If automatic answers cannot be given because of the key, credit, a spending limit, the model or your account, the bar says so once.
- Collapse the bar with its collapse button or `Ctrl+Shift+\` (`Cmd+Shift+\` on a Mac). Select the tile to expand it. **Settings → Shortcuts** lists both shortcuts.
- While a meeting runs, Settings shows only **Meeting bar**: the bar's look and auto-answer. Other settings and keys wait until the meeting ends.
- While the meeting listens the main window is hidden, with no taskbar button. On a Mac the app leaves the Dock too, but an icon you keep there, or one among the Dock's recent apps, stays.
- Press **End** to stop listening and return to the main window.

The bar stays above other windows. On a Wayland session on Linux, the installed app restarts itself under XWayland to do this.

On Windows, **Hide the meeting bar from screen shares** asks Windows to leave the bar out of captures that honour that exclusion. On macOS the same switch is offered, but a capture that uses ScreenCaptureKit can still include the bar. On Linux the switch is not offered. Turn it on before the meeting; the choice holds for the whole meeting. [Screen sharing](privacy-and-consent.md#screen-sharing)

## Update or uninstall

- **Update.** In the clone, run `git fetch --tags`, check out the new release tag, then run `npm ci` and `npm run setup`. Setup replaces the previous install.
- **Uninstall on Windows.** Find Howdunnit under **Apps** in Windows Settings and select **Uninstall**. Your settings, keys and project indexes stay in `%APPDATA%\howdunnit`. To remove them too, quit the app and delete that folder. [Data layout](data-layout.md)
- **Uninstall on Linux.** On Debian and Ubuntu, setup installs a deb: run `sudo apt remove howdunnit`. On other distributions, delete `~/.local/bin/howdunnit.AppImage` and `~/.local/share/applications/howdunnit.desktop`. Your settings, keys and project indexes stay in `$XDG_CONFIG_HOME/howdunnit`, or `~/.config/howdunnit` when that variable is unset. Quit the app before deleting that folder.
- **Uninstall on macOS.** Move `~/Applications/howdunnit.app` to the Trash. Your settings, keys and project indexes stay in `~/Library/Application Support/howdunnit`. Quit the app before deleting that folder.

## Troubleshooting

| What you see | What to do |
|---|---|
| PowerShell says running scripts is disabled | Use `npm.cmd` for each command: `npm.cmd ci`, `npm.cmd run setup`. |
| `npm ci` or setup refuses your Node version | Install Node 24.22.1 or a later 24 from <https://nodejs.org/dist/latest-v24.x/>. Newer lines are refused because Electron 45 runs on Node 24. Open a new terminal and check `node --version`. |
| Setup says this computer's architecture is not supported | Windows and Linux build for x64 and arm64. macOS builds for Apple Silicon (arm64) only. Setup reads the architecture from Node: check `node -p "process.arch"` and install that build of Node 24. |
| Build, packaging or installation fails | Read the lines above the failing step. If installing failed, close any open copy of Howdunnit and run setup again. |
| Windows or antivirus blocks the unsigned build | Check the protection tool's history and put the exact message in a bug report. |
| "Add an API key for _provider_ to use your projects." or "Choose a model for _provider_ to use your projects." | Open **Settings → Answers**, enter and test the key, or choose a model. |
| A banner says you are signed out of Howdunnit | The session ended: you signed out, or the server ended it. Select **Sign in** in the banner; nothing else changes and your projects stay. |
| The account panel says the account is stopped | The panel offers **Sign out**. The app has no control that changes the account's state. |
| An answer says the hours, the answers or the typed questions of your Howdunnit account are used up, or that requests are paused | The Howdunnit account refused the request. What is used up starts again with your next month. A plan that is ending has no next month. More hours can be bought on your account page; for a pause, try again later. |
| A meeting ends saying another meeting was started with your account | An account has one live meeting, and the newer one goes on. Starting a meeting here again ends that one. |
| Preparing or catching up says your Howdunnit account has no project place for this project | The projects prepared first keep the places; a project that already has its notes can still be asked about. Choose **Remove project** on one prepared before it, or free a place on your account page. |
| The provider reports no credit | Top up the provider's balance or quota, then choose **Continue preparing**, or **Read the rest** where only history is left. |
| The card says the spending limit set with the AI provider is reached | Raise the limit with the provider or wait for it to reset, then choose **Continue preparing**, or **Read the rest** where only history is left. |
| The card says files were left out, or that the provider declined to write parts or pages | The project can be asked. A left-out file is asked about again when it changes; its code is used in answers meanwhile. Choose **Catch up on changes** after you change files. |
| The card says the code was not read because of Git | Do what the card says: install Git, make the folder it names trusted by Git, remove settings that point to another computer, or run `git status` in the folder. Where it says the folder's Git data belongs to another folder, Howdunnit does not read it: if a worktree or its main folder was moved, run `git worktree repair` in the folder that was moved; otherwise make a plain clone and connect that folder. Clones made with `git clone --shared` or `--reference`, folders made with `--separate-git-dir`, and repositories whose settings keep the branches in another place, are among these. Then choose **Prepare project** or **Catch up on changes**. |
| The card says no code or settings that Howdunnit can read were found | Check that you connected the right folder and that `.gitignore` does not leave its code out. Documents or pictures alone are not prepared. Then choose **Prepare project** or **Catch up on changes**. |
| The card says the project notes are not complete | Choose **Continue preparing**. |
| The card says the model's replies could not be used | Choose another model in **Settings → Answers**, then **Continue preparing**, or **Read the rest** where only history is left. With the Howdunnit account, choose the same button without changing anything. |
| The card says the provider declined to write the overview | Choose **Continue preparing**, or with your own key choose another model in **Settings → Answers** first. |
| The card says the index was made by another version | Choose **Remove project** in the card's menu, then add the folder again with **Connect new project**. |
| The card says the index of this project is damaged | Choose **Remove project** in the card's menu, then add the folder again with **Connect new project**. |
| The card says the disk is full | Free some space, then choose what the card says: **Prepare project**, **Continue preparing** or **Read the rest**. |
| The bar says **Reconnecting** | The connection to Deepgram was lost. Howdunnit tries again for up to a minute, and what is said meanwhile is not heard. If it does not come back, the meeting ends (or, for the microphone alone, goes on without it): check your connection and start the meeting again. |
| Ollama cannot be reached | Start Ollama and check the endpoint in **Settings → Answers**. |
| The audio check hears nothing | Play sound on the computer. If the microphone is missing, allow desktop apps to use it in Windows' microphone privacy settings. On a Mac, if you refused a permission macOS asked for, turn Howdunnit back on in **System Settings → Privacy & Security**, under **Microphone** or, for Mac audio, **Screen & System Audio Recording**, then quit and reopen Howdunnit. On Linux, PC audio follows the default output in the sound settings. |
| After an update on a Mac, a prompt asks about "howdunnit Safe Storage" in your keychain | Enter your login keychain password and choose **Always Allow**. Your saved keys stay, and the prompt does not return until the next update. The app opens its window after you answer. A fresh install does not show it. |
| On Linux, "Secure key storage is unavailable on this system, so the key was not saved." | Keys are saved only in a desktop keyring (GNOME Keyring or KWallet). Install and unlock one, then enter the key again. |

To run from source with hot reload, or to run the tests, see [Contributing](../CONTRIBUTING.md).
