import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { barSettingsView, type BarSettings } from '../../src/shared/bar-settings';
import { DEFAULT_SETTINGS } from '../../src/shared/constants';
import { IPC } from '../../src/shared/ipc-contract';
import type { Settings } from '../../src/shared/types';

// The bar's page is told only the settings it reads: no project folder, no provider and no address ever reaches it (threat model T31).

const ADDRESS = 'http://10.0.0.7:8080/v1';
const FOLDER = 'C:\\Users\\someone\\code\\secret-project';

/** A full settings object with a project folder and a typed provider address in it, so a leak of either is visible. */
function fullSettings(): Settings {
  const s = structuredClone(DEFAULT_SETTINGS);
  s.projects = [{ id: 'abcdef0123456789', name: 'secret-project', path: FOLDER }];
  s.activeProjectId = 'abcdef0123456789';
  s.llm.provider = 'openai-compatible';
  for (const entry of Object.values(s.llm.endpoints)) (entry as { baseURL: string }).baseURL = ADDRESS;
  s.meeting.micDevice = { id: 'mic-1', label: 'Desk microphone' };
  s.meeting.hideFromScreenShare = true;
  return s;
}

const h = vi.hoisted(() => ({
  invoke: new Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>>(),
  current: null as unknown,
}));

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '', getVersion: () => '0', getAppPath: () => '' },
  ipcMain: {
    handle: (c: string, f: (e: unknown, ...a: unknown[]) => Promise<unknown>) => void h.invoke.set(c, f),
    on: vi.fn(),
  },
}));
vi.mock('../../src/main/services/config/settings', () => ({ settings: () => ({ get: () => h.current }) }));
vi.mock('../../src/main/services/config/settings-patch', () => ({ applySettingsPatch: async () => h.current }));

const rendererDir = join(tmpdir(), 'howdunnit-app', 'out', 'renderer');
const page = (name: string) => pathToFileURL(join(rendererDir, name, 'index.html')).href;
const event = (senderId: number, name: string) => ({
  sender: { id: senderId, isDestroyed: () => false, send: vi.fn() },
  senderFrame: { url: page(name), parent: null },
});

describe('barSettingsView', () => {
  it('holds exactly the fields the bar reads, and nothing else', () => {
    const view = barSettingsView(fullSettings());
    expect(view).toEqual({
      activeProjectId: 'abcdef0123456789',
      overlay: { opacity: DEFAULT_SETTINGS.overlay.opacity, fontSize: DEFAULT_SETTINGS.overlay.fontSize },
      hotkeys: { toggleVisibility: DEFAULT_SETTINGS.hotkeys.toggleVisibility, askNow: DEFAULT_SETTINGS.hotkeys.askNow },
      meeting: {
        autoAnswer: DEFAULT_SETTINGS.meeting.autoAnswer,
        micDevice: { id: 'mic-1', label: 'Desk microphone' },
      },
    });
    const text = JSON.stringify(view);
    expect(text).not.toContain(FOLDER.replaceAll('\\', '\\\\'));
    expect(text).not.toContain('secret-project');
    expect(text).not.toContain(ADDRESS);
  });

  it('copies field by field: a field added to a settings group does not reach the bar', () => {
    const s = fullSettings() as Settings & { overlay: { extra?: string } };
    s.overlay.extra = ADDRESS;
    expect(JSON.stringify(barSettingsView(s))).not.toContain(ADDRESS);
  });

  it('has no projects, provider or address in its type', () => {
    expectTypeOf<BarSettings>().not.toHaveProperty('projects');
    expectTypeOf<BarSettings>().not.toHaveProperty('llm');
    expectTypeOf<BarSettings>().not.toHaveProperty('stt');
    expectTypeOf<keyof BarSettings>().toEqualTypeOf<'activeProjectId' | 'overlay' | 'hotkeys' | 'meeting'>();
    expectTypeOf<keyof BarSettings['meeting']>().toEqualTypeOf<'autoAnswer' | 'micDevice'>();
    // the screen-share choice is main's alone (T12): the bar is never told it
    expectTypeOf<BarSettings['meeting']>().not.toHaveProperty('hideFromScreenShare');
    const view: BarSettings = barSettingsView(fullSettings());
    // @ts-expect-error the bar's settings have no project list
    expect(view.projects).toBeUndefined();
  });
});

describe('settings:get and the reply of settings:set', () => {
  beforeEach(async () => {
    vi.resetModules();
    h.invoke.clear();
    h.current = fullSettings();
    const handle = await import('../../src/main/ipc/handle');
    handle.setSenderPolicy({ devOrigin: null, rendererDir });
    handle.setWindowIds({ main: () => 10, bar: () => 20, test: () => 30 });
    const { registerSettingsIpc } = await import('../../src/main/ipc/settings');
    registerSettingsIpc(() => false);
  });

  it('from the bar returns the bar view: no project folder and no provider address', async () => {
    const got = await h.invoke.get(IPC.settingsGet)!(event(20, 'overlay'));
    expect(got).toEqual(barSettingsView(fullSettings()));
    expect(got).not.toHaveProperty('projects');
    expect(got).not.toHaveProperty('llm');
    expect(JSON.stringify(got)).not.toContain(ADDRESS);
  });

  it('from the main window returns the whole settings object', async () => {
    const got = await h.invoke.get(IPC.settingsGet)!(event(10, 'app'));
    expect(got).toEqual(fullSettings());
  });

  it('settings:set from the bar replies with the bar view, not the whole settings object', async () => {
    const got = await h.invoke.get(IPC.settingsSet)!(event(20, 'overlay'), { overlay: { opacity: 0.5 } });
    expect(got).toEqual(barSettingsView(fullSettings()));
    expect(JSON.stringify(got)).not.toContain(ADDRESS);
  });

  it('settings:set from the main window replies with the whole settings object', async () => {
    const got = await h.invoke.get(IPC.settingsSet)!(event(10, 'app'), { overlay: { opacity: 0.5 } });
    expect(got).toEqual(fullSettings());
  });
});
