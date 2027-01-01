import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { registerSettingsIpc } from '../../../src/main/ipc/settings';
import { watchSettingsBroadcast } from '../../../src/main/ipc/settings-broadcast';
import { defaultSenderPolicy } from '../../../src/main/ipc/handle';
import { DEFAULT_SETTINGS } from '../../../src/shared/constants';
import { IPC } from '../../../src/shared/ipc-contract';
import type { Settings } from '../../../src/shared/types';
import { fromRoot } from '../../helpers/paths';

// A project's number with the Howdunnit account stays in the main process: no page is told it.

const h = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  windows: [] as unknown[],
  subscriber: null as null | ((next: unknown) => void),
  current: null as unknown,
}));

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => '' },
  BrowserWindow: { getAllWindows: () => h.windows },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}));
vi.mock('../../../src/main/ipc/handle', async (original) => ({
  ...(await original<object>()),
  handle: (channel: string, _schema: unknown, fn: (event: unknown, ...args: unknown[]) => unknown) =>
    h.handlers.set(channel, fn),
  senderWindow: () => 'main',
}));
vi.mock('../../../src/main/windows/main-window', async (original) => ({
  ...(await original<object>()),
  mainWindowId: () => 10,
}));
vi.mock('../../../src/main/services/config/settings', () => ({
  settings: () => ({
    get: () => h.current,
    subscribe: (fn: (next: unknown) => void) => (h.subscriber = fn),
  }),
}));
vi.mock('../../../src/main/services/config/settings-patch', () => ({
  applySettingsPatch: () => Promise.resolve(h.current),
}));

describe('what the main window is told of the settings', () => {
  it('never holds a project’s account number', async () => {
    const number = 'b'.repeat(32);
    const full: Settings = structuredClone(DEFAULT_SETTINGS);
    full.projects = [{ id: 'abcdef0123456789', name: 'p', path: '/p', accountProject: number }];
    h.current = full;

    registerSettingsIpc(() => false);
    const got = await h.handlers.get(IPC.settingsGet)!({});
    const set = await h.handlers.get(IPC.settingsSet)!({}, {});

    const send = vi.fn();
    const url = pathToFileURL(join(fromRoot('src/main/renderer'), 'app', 'index.html')).href;
    h.windows = [{ isDestroyed: () => false, webContents: { id: 10, send, mainFrame: { url, parent: null } } }];
    watchSettingsBroadcast(defaultSenderPolicy());
    h.subscriber!(full);

    for (const reply of [got, set, send.mock.calls[0]![1]]) {
      expect((reply as Settings).projects).toEqual([{ id: 'abcdef0123456789', name: 'p', path: '/p' }]);
    }
    expect(full.projects[0]!.accountProject).toBe(number);
  });
});
