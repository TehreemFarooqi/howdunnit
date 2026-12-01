import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultSenderPolicy } from '../../../src/main/ipc/handle';
import { watchSettingsBroadcast } from '../../../src/main/ipc/settings-broadcast';
import { barSettingsView } from '../../../src/shared/bar-settings';
import { DEFAULT_SETTINGS } from '../../../src/shared/constants';
import { IPC } from '../../../src/shared/ipc-contract';
import type { Settings } from '../../../src/shared/types';
import { fromRoot } from '../../helpers/paths';

const h = vi.hoisted(() => ({
  windows: [] as unknown[],
  subscriber: null as null | ((next: unknown) => void),
  mainId: null as number | null,
  barId: null as number | null,
}));

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => '' },
  BrowserWindow: {
    getAllWindows: () => h.windows,
  },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}));
vi.mock('../../../src/main/services/config/settings', () => ({
  settings: () => ({
    subscribe: (fn: (next: unknown) => void) => {
      h.subscriber = fn;
    },
  }),
}));
vi.mock('../../../src/main/windows/main-window', async (original) => ({
  ...(await original<object>()),
  mainWindowId: () => h.mainId,
}));
vi.mock('../../../src/main/windows/overlay-id', async (original) => ({
  ...(await original<object>()),
  overlayWebContentsId: () => h.barId,
}));

// defaultSenderPolicy() resolves the page folder next to the main bundle (here src/main/renderer).
const rendererDir = fromRoot('src/main/renderer');

function fakeWindow(url: string, parent: unknown = null, destroyed = false, id = 0) {
  return {
    isDestroyed: () => destroyed,
    webContents: { id, send: vi.fn(), mainFrame: { url, parent } },
  };
}

const page = (name: string): string => pathToFileURL(join(rendererDir, name, 'index.html')).href;
const ADDRESS = 'http://10.0.0.7:8080/v1';

/** A full settings object with a project folder and a typed provider address in it. */
function fullSettings(): Settings {
  const s = structuredClone(DEFAULT_SETTINGS);
  s.projects = [{ id: 'abcdef0123456789', name: 'secret-project', path: 'C:\\code\\secret-project' }];
  s.activeProjectId = 'abcdef0123456789';
  for (const entry of Object.values(s.llm.endpoints)) (entry as { baseURL: string }).baseURL = ADDRESS;
  return s;
}

beforeEach(() => {
  h.windows = [];
  h.subscriber = null;
  h.mainId = null;
  h.barId = null;
  watchSettingsBroadcast(defaultSenderPolicy());
});

describe('settings:changed broadcast', () => {
  it('reaches only windows showing one of our own pages', () => {
    const ours = fakeWindow(page('overlay'));
    const foreign = fakeWindow('https://evil.example/');
    const destroyed = fakeWindow(page('app'), null, true);
    h.windows = [ours, foreign, destroyed];
    const next = fullSettings();
    h.subscriber!(next);
    expect(ours.webContents.send).toHaveBeenCalledWith(IPC.evSettingsChanged, barSettingsView(next));
    expect(foreign.webContents.send).not.toHaveBeenCalled();
    expect(destroyed.webContents.send).not.toHaveBeenCalled();
  });

  it('a window whose frame is gone does not stop the others from getting the update', () => {
    const broken = {
      isDestroyed: () => false,
      webContents: {
        send: vi.fn(),
        get mainFrame(): never {
          throw new Error('Render frame was disposed');
        },
      },
    };
    const ours = fakeWindow(page('overlay'));
    h.windows = [broken, ours];
    expect(() => h.subscriber!(fullSettings())).not.toThrow();
    expect(broken.webContents.send).not.toHaveBeenCalled();
    expect(ours.webContents.send).toHaveBeenCalledTimes(1);
  });

  it('the main window gets the whole settings object; the bar gets only its own view, with no project folder and no address', () => {
    h.mainId = 10;
    h.barId = 20;
    const main = fakeWindow(page('app'), null, false, 10);
    const bar = fakeWindow(page('overlay'), null, false, 20);
    h.windows = [main, bar];
    const next = fullSettings();
    h.subscriber!(next);
    expect(main.webContents.send).toHaveBeenCalledWith(IPC.evSettingsChanged, next);
    expect(bar.webContents.send).toHaveBeenCalledWith(IPC.evSettingsChanged, barSettingsView(next));
    const sent = bar.webContents.send.mock.calls[0]![1] as object;
    expect(sent).not.toHaveProperty('projects');
    expect(sent).not.toHaveProperty('llm');
    expect(JSON.stringify(sent)).not.toContain(ADDRESS);
    expect(JSON.stringify(sent)).not.toContain('secret-project');
  });
});
