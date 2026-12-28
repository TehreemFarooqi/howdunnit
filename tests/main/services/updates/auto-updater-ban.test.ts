import { describe, expect, it } from 'vitest';
import { banMessages } from '../../../helpers/eslint-ban';

// The ban must still match its target: every way an import can reach Electron's updater is an error outside its one module.
const messagesFor = (filePath: string, code: string): Promise<string[]> =>
  banMessages('no-restricted-imports', filePath, code);
const FORMS = [
  "import { autoUpdater } from 'electron';\nvoid autoUpdater;\n",
  "import { autoUpdater } from 'electron/main';\nvoid autoUpdater;\n",
  "import electron from 'electron';\nvoid electron.autoUpdater;\n",
  "import electron from 'electron/main';\nvoid electron.autoUpdater;\n",
  "import * as electron from 'electron';\nvoid electron.autoUpdater;\n",
  "export { autoUpdater } from 'electron';\n",
];

describe('autoUpdater import ban', () => {
  it.each(FORMS)('refuses it outside the updates module: %s', async (code) => {
    for (const file of ['src/main/index.ts', 'src/main/ipc/updates.ts'])
      expect(await messagesFor(file, code), file).not.toEqual([]);
  });

  it('allows the updates module', async () => {
    expect(await messagesFor('src/main/services/updates/mac-updates.ts', FORMS[0]!)).toEqual([]);
  });
});
