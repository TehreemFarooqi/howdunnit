# Getting started

[Install Howdunnit on Windows](../README.md#install-on-windows), then open it from the Start Menu.

## First-time setup

A Store build opens on a first page that looks like the empty home page, with the film strip, and has **Create account**, **Sign in** and **Use your own API keys**. **Create account** and **Sign in** open the same sign-in page in your browser, and the page reads as sign-up for **Create account**. The sign-in panel then appears on the same page in place of the buttons, with a small **Back** link. Once you are signed in, the app goes to the home page, where **Connect a project** is; there is no Transcription step on this path: meetings use the account for speech, and the app names no service for it. **Use your own API keys** leads to the provider list below without the account; **Back** returns to the first page. The build installed from GitHub opens on the same first page, with the same heading, and shows the answers provider's fields (provider, key, model, **Test connection** and **Next**) in place of the account buttons; it has no account and never contacts Howdunnit's server. Both builds say the same one-line summary under the heading: your code is read on this PC and only redacted parts are sent. On the first page the logo is not a control, and focus starts on the page heading.

While answers use the Howdunnit account, every screen follows its state. Signed out, whatever the cause (you signed out, the app was restarted, or the server ended the session), the home page with no project is this same first page, and signing in there leads to the empty home page. With projects, the list stays and a banner says you are signed out, with **Sign in**, which signs in on the home page itself, and **Use your own API keys**, which opens **Settings → Answers**; **Connect new project** and the cards grey what needs answers (each says why, and the banner is the reason **Connect new project** points at), and the Ask view and the before-you-start screen of a meeting say the same with the same **Sign in**. A stopped account shows a banner with **Use your own API keys** and **Sign out**, and Settings → Answers says the same instead of "Answers use this account.", with the same two buttons; a paused service or an account that cannot be reached shows a banner with **Try again**. The home page reads the account when it is shown and each time the account changes.

1. **Answers.** Choose a provider, enter its key if it needs one, then press **Test connection** and **Next**. With Ollama, choose a model your endpoint has. [Providers](providers.md) lists the options.
   - **Howdunnit account (Store builds only).** The build installed from GitHub has no account and uses your own keys. In a Store build, select **Create account** or **Sign in** on the first page (in Settings, choose **Howdunnit account** in the provider list and select **Sign in**). Your browser opens the sign-in page. While the panel waits, a small green dot moves beside "Finish signing in in your browser.", **Open the sign-in page again** is a link, and **Paste code** with **Use code** appears. When the browser finishes, the app takes the link back; if this window does not pick it up, paste the code from the page and select **Use code**. A code the server refuses, a failed server, a replaced sign-in or a sign-in that timed out ends that sign-in: the panel says why, the dot and **Paste code** go, and **Sign in** (**Create account** when you chose that) starts a new one. Focus stays on the button you pressed or moves to the control that takes its place. Once you are signed in, setup uses the account for answers at once when no project is prepared yet and goes to the home page. When a project is already prepared, select **Use Howdunnit account for answers**, read the projects the confirmation lists, and select **Use Howdunnit account** to confirm; setup then goes to the home page. A new account is used like any other. A stopped account stays on the first page with "Your Howdunnit account has been stopped.", **Use your own API keys** and **Sign out**. A paused service or an account that cannot be reached still finishes setup and goes to the home page, where its banner says so. There is no key to enter and no connection test. Signing in, pasting a code, signing out and switching to the account are not possible while a meeting runs. [Howdunnit account](providers.md#howdunnit-account)
2. **Transcription.** With your own keys, for live meetings, enter a Deepgram key, press **Test connection**, then **Finish**. For typed questions only, choose **Skip for now**.

## Try the sample project first

In the cloned `howdunnit` folder, run:

```powershell
npm run sample
```

This creates **Howdunnit Billing Sample** in `..\howdunnit-sample`, beside the clone. On Home, select **Connect a project** (or **Connect new project** if Home already lists projects), choose that folder, read the sheet, and select **Prepare project**. Preparing uses the provider you set up and may cost money. [Provider costs](providers.md#costs)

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

Select **Connect new project**, choose a folder, read the sheet and select **Prepare project**. Preparing has no spending cap. The card shows progress and, for models with a known price, the spend so far; with the Howdunnit account it shows no spend, because the cost is included in your account. **Stop** keeps the pages already written, and **Continue preparing** picks up where the build left off, also after a restart.

After you change the code, **Catch up on changes** rewrites the pages that are out of date or missing. **Remove project**, in the card's menu, deletes the project's index, project notes and agreement from your PC. [Privacy and consent](privacy-and-consent.md) says what each action sends.

## Meetings

### Before the call

1. On a prepared project's card, choose **Start meeting**. With your own keys and no Deepgram key, Howdunnit opens **Settings → Transcription** first; save and test the key, then choose **Back to the meeting**.
2. The **Start a meeting** screen lists what goes to which provider and has three switches: **Listen to my microphone in meetings**, **Answer questions without being asked** and **Hide the meeting bar from screen shares**. All three start off, and Howdunnit remembers your choice.
3. Optionally select **Test audio** under **Check your audio**. Listen for the chime and, with the microphone on, speak to check its level. The check sends no audio anywhere.
4. Tell the other people on the call that an assistant is listening, get any consent your workplace and jurisdiction require, and make sure AI assistance is allowed. Then press **Start meeting**. [Meeting privacy](privacy-and-consent.md#meetings) · [Responsible use](../ETHICS.md)

### During the call

- **Auto-answer** listens only to the other people on the call, heard through your PC audio, never to your microphone. When one of their turns sounds like a question, Howdunnit writes the question out from the last six turns and answers it.
- **Answer** (`Ctrl+Shift+Space` by default) forms a question from the last six turns even when the last one was not a question. Use it for your own questions or anything auto-answer skipped, or type a question on the bar.
- The bar switches the PC audio, the microphone and **Auto answer** on and off. A dot on the bar and on its collapsed tile shows that a source is on; with every source off the bar says **Paused**.
- Collapse the bar with its collapse button or `Ctrl+Shift+\`. Select the tile to expand it. **Settings → Shortcuts** lists both shortcuts.
- While a meeting runs, Settings shows only **Meeting bar**: the bar's look and auto-answer. Other settings and keys wait until the meeting ends.
- Press **End** to stop listening and return to the main window.

The meeting bar is not hidden from screen shares unless you turn on **Hide the meeting bar from screen shares** before the meeting. The choice holds for the whole meeting. [Screen sharing](privacy-and-consent.md#screen-sharing)

## Update or uninstall

- **Update.** In the clone, run `git fetch --tags`, check out the new release tag, then run `npm ci` and `npm run setup`.
- **Uninstall.** Find Howdunnit under **Apps** in Windows Settings and select **Uninstall**. Your settings, keys and project indexes stay in `%APPDATA%\howdunnit`. To remove them too, quit the app and delete that folder. [Data layout](data-layout.md)

## Troubleshooting

| What you see | What to do |
|---|---|
| PowerShell says running scripts is disabled | Use `npm.cmd` for each command: `npm.cmd ci`, `npm.cmd run setup`. |
| `npm ci` or setup refuses your Node version | Install Node 24.22.1 or a later 24 from <https://nodejs.org/dist/latest-v24.x/>. Newer lines are refused because Electron 45 runs on Node 24. Open a new terminal and check `node --version`. |
| Setup says the PC reports an architecture Howdunnit is not built for | Howdunnit builds for 64-bit Windows, x64 and arm64. Setup reads the architecture from Node: check `node -p "process.arch"` and install the x64 or ARM64 build of Node 24. |
| Build, packaging or installation fails | Read the lines above the failing step. If installing failed, close any open copy of Howdunnit and run setup again. |
| Windows or antivirus blocks the unsigned build | Check the protection tool's history and put the exact message in a bug report. |
| "Add an API key for _provider_ to use your projects." or "Choose a model for _provider_ to use your projects." | Open **Settings → Answers**, enter and test the key, or choose a model. |
| A banner says you are signed out of Howdunnit | The session ended: you signed out, or the server ended it. Select **Sign in** in the banner; nothing else changes and your projects stay. Or select **Use your own API keys**. |
| The account panel says the account is stopped | While answers use the account, the panel offers **Use your own API keys** and **Sign out**. When they do not, **Use Howdunnit account for answers** stays off while the account is stopped. The app has no control that changes the account's state. |
| An answer says the allowance for this month is used up, or that requests are paused | The Howdunnit account refused the request. The allowance starts again next month; for a pause, try again later. |
| The provider reports no credit | Top up the provider's balance or quota, then choose **Continue preparing**. |
| Ollama cannot be reached | Start Ollama and check the endpoint in **Settings → Answers**. |
| The audio check hears nothing | Play sound on the PC. If the microphone is missing, allow desktop apps to use it in Windows' microphone privacy settings. |

To run from source with hot reload, or to run the tests, see [Contributing](../CONTRIBUTING.md).
