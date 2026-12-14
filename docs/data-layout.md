# Data layout

Howdunnit keeps its data in your Windows account. [Privacy and consent](privacy-and-consent.md) says what goes to providers.

```
%APPDATA%\howdunnit\
  settings.json        app settings and the list of project folders; no keys
  secrets.json         provider keys and, in a Store build, the Howdunnit account session token, each encrypted by Windows (DPAPI, through Electron safeStorage)
  projects\<id>.db     one project's index: redacted text, and the project notes once you agree
```

Electron also keeps its own cache files in this folder.

Howdunnit also reads two folders it never changes: Claude Code's sessions in `%USERPROFILE%\.claude\projects` (or under `CLAUDE_CONFIG_DIR`), and Cursor's chats in `%APPDATA%\Cursor\User`. Only redacted excerpts from them are stored, in the project index.

- `settings.json` is checked when the app starts. Unknown or invalid fields are dropped and defaults fill the rest.
- `secrets.json` holds only encrypted keys and the account session token. They cannot be read on another PC or from another Windows account.
- A project index is not encrypted. It holds redacted text and is protected by your Windows account. **Remove project** deletes its `.db` file.
- Each index records its layout version. Howdunnit opens only an index of the version it was built for and leaves any other untouched. Such a project's card says **Reading did not finish**. Choose **Remove project**, then connect the folder again to build a new index.
- Meeting transcripts are never written to disk.
- Uninstalling Howdunnit leaves this folder in place. Delete it to remove everything.
