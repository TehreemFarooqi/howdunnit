import { tempDir } from '../../helpers/temp';
import { rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import pkg from '../../../package.json';
import { APP_USER_MODEL_ID, DEV_APP_USER_MODEL_ID } from '../../../src/shared/constants';
import { ROOT } from '../../helpers/paths';

const h = vi.hoisted(() => ({
  created: [] as Record<string, unknown>[],
  packaged: false,
  appPath: '',
  modelIds: [] as string[],
}));

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return h.packaged;
    },
    getAppPath: () => h.appPath,
    setAppUserModelId: (id: string) => void h.modelIds.push(id),
    // Never ready: what macOS does then is tested in platform/identity.test.ts.
    whenReady: () => new Promise<void>(() => undefined),
  },
  BrowserWindow: class {
    webContents = { on: vi.fn(), setWebRTCIPHandlingPolicy: () => undefined, setWindowOpenHandler: vi.fn() };
    constructor(options: Record<string, unknown>) {
      h.created.push(options);
    }
    loadURL() {
      return Promise.resolve();
    }
  },
}));

beforeEach(() => {
  h.created.length = 0;
  h.modelIds.length = 0;
  h.packaged = false;
  h.appPath = ROOT;
  vi.stubEnv('ELECTRON_RENDERER_URL', '');
  vi.resetModules();
});

describe('windowIconPath', () => {
  it('unpackaged: the ico on Windows and the png elsewhere, found under the app folder, only when the file exists', async () => {
    const { windowIconPath } = await import('../../../src/main/windows/secure-window');
    const all = (): boolean => true;
    expect(windowIconPath('/repo', false, 'win32', all)).toBe(join('/repo', 'build', 'icon.ico'));
    expect(windowIconPath('/repo', false, 'linux', all)).toBe(join('/repo', 'build', 'icon.png'));
    expect(windowIconPath('/repo', false, 'win32', (p) => p.endsWith('icon.png'))).toBe(
      join('/repo', 'build', 'icon.png'),
    );
    expect(windowIconPath('/repo', false, 'win32', () => false)).toBeUndefined();
  });

  it('packaged: no path and no look at the disk, because the executable carries the icon', async () => {
    const { windowIconPath } = await import('../../../src/main/windows/secure-window');
    const exists = vi.fn(() => true);
    expect(windowIconPath('/repo', true, 'win32', exists)).toBeUndefined();
    expect(exists).not.toHaveBeenCalled();
  });
});

describe('createSecureWindow and the icon', () => {
  it('passes the icon file of the repository in an unpackaged run, to either page', async () => {
    const { createSecureWindow } = await import('../../../src/main/windows/secure-window');
    createSecureWindow('app', {});
    createSecureWindow('overlay', {});
    expect(h.created).toHaveLength(2);
    for (const options of h.created) expect(String(options.icon)).toMatch(/build[\\/]icon\.(ico|png)$/);
    expect(statSync(String(h.created[0].icon)).isFile()).toBe(true);
  });

  it('passes no icon when the file is not there, and not in a packaged app even though the file is', async () => {
    const empty = tempDir('hd-icon-');
    try {
      h.appPath = empty;
      const { createSecureWindow } = await import('../../../src/main/windows/secure-window');
      createSecureWindow('app', {});
      expect('icon' in h.created[0]).toBe(false);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
    h.packaged = true;
    h.appPath = ROOT;
    vi.resetModules();
    const { createSecureWindow } = await import('../../../src/main/windows/secure-window');
    createSecureWindow('overlay', {});
    expect('icon' in h.created[1]).toBe(false);
  });
});

describe('the user model id', () => {
  it('is the appId of the build section, so the taskbar groups the windows under the product', () => {
    expect(APP_USER_MODEL_ID).toBe(pkg.build.appId);
  });

  it('a packaged app sets the appId on Windows and does not on other systems', async () => {
    h.packaged = true;
    const { applyAppIdentity } = await import('../../../src/main/windows/app-identity');
    applyAppIdentity();
    expect(h.modelIds).toEqual(process.platform === 'win32' ? [APP_USER_MODEL_ID] : []);
  });

  it('an unpackaged run sets its own id on Windows, so the shortcut of an installed copy does not decide its taskbar icon', async () => {
    const { applyAppIdentity, appUserModelId } = await import('../../../src/main/windows/app-identity');
    applyAppIdentity();
    expect(h.modelIds).toEqual(process.platform === 'win32' ? [DEV_APP_USER_MODEL_ID] : []);
    expect(DEV_APP_USER_MODEL_ID).not.toBe(APP_USER_MODEL_ID);
    expect(appUserModelId(true)).toBe(APP_USER_MODEL_ID);
    expect(appUserModelId(false)).toBe(DEV_APP_USER_MODEL_ID);
  });
});
