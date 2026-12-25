# Data layout

Howdunnit keeps its data in your user account's application data folder. [Privacy and consent](privacy-and-consent.md) says what goes to providers.

On Windows this is `%APPDATA%\howdunnit`, on Linux `$XDG_CONFIG_HOME/howdunnit` (`~/.config/howdunnit` when that variable is unset), and on macOS `~/Library/Application Support/howdunnit`.

```
howdunnit/
  settings.json        app settings and the list of project folders; no keys
  secrets.json         provider keys and, in a Store build, the Howdunnit account session token, each encrypted by the operating system's key store (through Electron safeStorage)
  projects/<id>.db     one project's index: redacted text, and the project notes once you agree
```

Electron also keeps its own cache files in this folder.

Howdunnit also reads two folders it never changes: Claude Code's sessions in `.claude/projects` in your home folder (or under `CLAUDE_CONFIG_DIR`), and Cursor's chats in its user folder (`%APPDATA%\Cursor\User` on Windows, `~/.config/Cursor/User` on Linux, `~/Library/Application Support/Cursor/User` on macOS). Only redacted excerpts from them are stored, in the project index.

- `settings.json` is checked when the app starts. Unknown or invalid fields are dropped and defaults fill the rest. A file that another program holds is read again for about a second; while it stays held, nothing is saved over it.
- `secrets.json` holds only encrypted keys and the account session token. They cannot be read on another computer or from another user account.
- A project index is not encrypted. It holds redacted text and is protected by your user account. **Remove project** deletes its `.db` file.
- Each index records its layout version. Howdunnit opens only an index of the version it was built for and leaves any other untouched. Such a project's card says that its index was made by another version. Choose **Remove project**, then connect the folder again to build a new index.
- Meeting transcripts are never written to disk.
- Uninstalling Howdunnit leaves this folder in place. Delete it to remove everything.
