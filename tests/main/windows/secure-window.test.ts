import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as SecureWindowModule from '../../../src/main/windows/secure-window';
import { ROOT } from '../../helpers/paths';

const h = vi.hoisted(() => ({
  created: [] as { options: Record<string, unknown>; order: string[] }[],
  packaged: false,
  load: (): Promise<void> => Promise.resolve(),
  destroyOnLoad: false,
}));

function makeWc() {
  const listeners = new Map<string, (event: { preventDefault: () => void }, url?: string) => void>();
  const wc = {
    listeners,
    setWebRTCIPHandlingPolicy: vi.fn(),
    openHandler: null as null | (() => { action: string }),
    on: vi.fn((name: string, fn: never) => listeners.set(name, fn)),
    setWindowOpenHandler: vi.fn((fn: never) => {
      wc.openHandler = fn;
    }),
  };
  return wc;
}

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return h.packaged;
    },
    getAppPath: () => ROOT,
  },
  BrowserWindow: class {
    webContents = makeWc();
    order: string[] = [];
    loaded = '';
    destroyed = false;
    isDestroyed() {
      return this.destroyed;
    }
    constructor(public options: Record<string, unknown>) {
      h.created.push({ options, order: this.order });
    }
    loadURL(url: string) {
      this.order.push('load');
      this.loaded = url;
      if (h.destroyOnLoad) this.destroyed = true;
      return h.load();
    }
    destroy() {
      this.order.push('destroy');
      this.destroyed = true;
    }
  },
}));

let mod: typeof SecureWindowModule;
beforeEach(async () => {
  h.created.length = 0;
  h.packaged = false;
  h.load = () => Promise.resolve();
  h.destroyOnLoad = false;
  vi.stubEnv('ELECTRON_RENDERER_URL', '');
  vi.resetModules();
  mod = await import('../../../src/main/windows/secure-window');
});

describe('secureWebPreferences', () => {
  it('is sandboxed, isolated, node-free and web-secure', () => {
    expect(mod.secureWebPreferences('/p/preload.js')).toMatchObject({
      preload: '/p/preload.js',
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      allowRunningInsecureContent: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
    });
  });

  // The Mac packages carry no Bluetooth usage text, and macOS stops an app that opens Bluetooth without one.
  it('gives a page of the packed app no developer tools', () => {
    expect(mod.secureWebPreferences('/p/preload.js').devTools).toBe(true);
    h.packaged = true;
    expect(mod.secureWebPreferences('/p/preload.js').devTools).toBe(false);
  });

  it('gives no page the Web Bluetooth API', () => {
    expect(mod.secureWebPreferences('/p/preload.js').disableBlinkFeatures?.split(',')).toContain('WebBluetooth');
  });
});

describe('createSecureWindow', () => {
  it('forces secure web preferences even if a caller tries to pass its own', () => {
    mod.createSecureWindow('overlay', { width: 1, webPreferences: { sandbox: false, nodeIntegration: true } } as never);
    const prefs = h.created[0].options.webPreferences as Record<string, unknown>;
    expect(prefs.sandbox).toBe(true);
    expect(prefs.nodeIntegration).toBe(false);
    expect(prefs.contextIsolation).toBe(true);
    expect(String(prefs.preload)).toMatch(/preload[\\/]index\.js$/);
  });

  it('wires navigation, redirect and webview guards and denies window.open', () => {
    const win = mod.createSecureWindow('overlay', {}) as unknown as { webContents: ReturnType<typeof makeWc> };
    const wc = win.webContents;
    for (const name of ['will-navigate', 'will-redirect', 'will-attach-webview']) {
      expect(wc.listeners.has(name), name).toBe(true);
    }
    expect(wc.openHandler!()).toEqual({ action: 'deny' });
  });

  it('tells WebRTC to use no UDP outside a proxy', () => {
    const win = mod.createSecureWindow('overlay', {}) as unknown as { webContents: ReturnType<typeof makeWc> };
    expect(win.webContents.setWebRTCIPHandlingPolicy).toHaveBeenCalledWith('disable_non_proxied_udp');
  });

  it('runs beforeLoad before the page is loaded', () => {
    mod.createSecureWindow('overlay', {}, (win) => {
      (win as unknown as { order: string[] }).order.push('before');
    });
    expect(h.created[0].order).toEqual(['before', 'load']);
  });

  it('destroys the hidden window and skips loading when beforeLoad throws', () => {
    expect(() =>
      mod.createSecureWindow('overlay', {}, () => {
        throw new Error('protection failed');
      }),
    ).toThrow('protection failed');
    expect(h.created).toHaveLength(1);
    expect(h.created[0].order).toEqual(['destroy']);
  });

  it('loads the page url for the named page', () => {
    const win = mod.createSecureWindow('app', {}) as unknown as { loaded: string };
    expect(win.loaded).toBe(mod.pageUrl('app'));
    expect(mod.pageUrl('app', 'http://localhost:5173')).toBe('http://localhost:5173/app/index.html?theme=dark');
    expect(mod.pageUrl('overlay', undefined)).toMatch(/^file:\/\/\/.*\/renderer\/overlay\/index\.html\?theme=dark$/);
  });
});

describe('page url by build kind', () => {
  it('uses the dev server from the environment when unpackaged', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173');
    expect(mod.pageUrl('overlay')).toBe('http://localhost:5173/overlay/index.html?theme=dark');
  });

  it('ignores ELECTRON_RENDERER_URL in a packaged build and loads the file page', () => {
    h.packaged = true;
    vi.stubEnv('ELECTRON_RENDERER_URL', 'https://evil.example');
    expect(mod.pageUrl('app')).toMatch(/^file:\/\/\/.*\/renderer\/app\/index\.html\?theme=dark$/);
    const win = mod.createSecureWindow('overlay', {}) as unknown as { loaded: string };
    expect(win.loaded).toMatch(/^file:\/\//);
  });
});

describe('theme in the page url', () => {
  it('carries the setting for both pages, in dev and file form', () => {
    for (const theme of ['dark', 'light', 'system'] as const) {
      for (const page of ['overlay', 'app'] as const) {
        expect(mod.pageUrl(page, 'http://localhost:5173', theme)).toBe(
          `http://localhost:5173/${page}/index.html?theme=${theme}`,
        );
        expect(mod.pageUrl(page, undefined, theme).endsWith(`/renderer/${page}/index.html?theme=${theme}`)).toBe(true);
      }
    }
  });

  it('keeps the #stt fragment after the query', () => {
    const win = mod.createSecureWindow('app', {}, undefined, 'stt', 'light') as unknown as { loaded: string };
    expect(win.loaded).toMatch(/index\.html\?theme=light#stt$/);
  });

  it('a window loaded with a fragment is still the same page', () => {
    const url = mod.pageUrl('app', 'http://localhost:5173', 'light');
    expect(mod.isSamePage(url + '#stt', url)).toBe(true);
  });

  it('only the three known values are written', () => {
    expect(mod.pageUrl('overlay', 'http://localhost:5173', 'sepia' as never)).toMatch(/\?theme=dark$/);
  });
});

describe('window background', () => {
  it('is the dark ground, or the light ground for a light app page', () => {
    expect(mod.windowBackground('dark', true)).toBe('#1c1e20');
    expect(mod.windowBackground('dark', false)).toBe('#1c1e20');
    expect(mod.windowBackground('light', true)).toBe('#eef0f1');
    expect(mod.windowBackground('system', true)).toBe('#1c1e20');
    expect(mod.windowBackground('system', false)).toBe('#eef0f1');
  });
});

describe('navigation and window policy', () => {
  const page = 'http://localhost:5173/overlay/index.html';

  it('blocks navigation away from the page, but allows a reload and hash changes', () => {
    const wc = makeWc();
    mod.guardNavigation(wc as never, page);
    for (const name of ['will-navigate', 'will-redirect']) {
      const run = (url: string): boolean => {
        const ev = { preventDefault: vi.fn() };
        wc.listeners.get(name)!(ev, url);
        return ev.preventDefault.mock.calls.length > 0;
      };
      expect(run('https://evil.example/'), name).toBe(true);
      expect(run('file:///C:/Windows/System32/x.html'), name).toBe(true);
      expect(run('http://localhost:5173/app/index.html'), name).toBe(true);
      expect(run(page), name).toBe(false);
      expect(run(page + '#section'), name).toBe(false);
    }
  });

  it('denies window.open and webview attachment', () => {
    const wc = makeWc();
    mod.guardNavigation(wc as never, page);
    expect(wc.openHandler!()).toEqual({ action: 'deny' });
    const ev = { preventDefault: vi.fn() };
    wc.listeners.get('will-attach-webview')!(ev);
    expect(ev.preventDefault).toHaveBeenCalled();
  });

  it('isSamePage ignores the hash and the query, nothing else', () => {
    expect(mod.isSamePage(page + '#a', page)).toBe(true);
    expect(mod.isSamePage(page + '?x=1', page)).toBe(true);
    expect(mod.isSamePage(page + '?theme=light', page + '?theme=dark')).toBe(true);
    expect(mod.isSamePage('http://localhost:5173/app/index.html?theme=dark', page + '?theme=dark')).toBe(false);
    expect(mod.isSamePage('https://evil.example/overlay/index.html?theme=dark', page + '?theme=dark')).toBe(false);
    expect(mod.isSamePage('not a url', page)).toBe(false);
  });

  it('isSamePage compares the host of a file address', () => {
    const own = 'file:///D:/app/out/renderer/app/index.html';
    expect(mod.isSamePage(own.replace('file://', 'file://host.invalid'), own)).toBe(false);
    expect(mod.isSamePage('file://localhost/D:/app/out/renderer/app/index.html', own)).toBe(true);
  });

  it('isSamePage treats a file address the same whatever the case of its drive letter', () => {
    expect(
      mod.isSamePage(
        'file:///D:/app/out/renderer/app/index.html?theme=dark',
        'file:///d:/app/out/renderer/app/index.html',
      ),
    ).toBe(true);
    expect(
      mod.isSamePage(
        'file:///d:/app/out/renderer/app/index.html',
        'file:///D:/app/out/renderer/app/index.html?theme=dark',
      ),
    ).toBe(true);
    expect(
      mod.isSamePage('file:///D:/app/out/renderer/overlay/index.html', 'file:///d:/app/out/renderer/app/index.html'),
    ).toBe(false);
    expect(
      mod.isSamePage('file:///E:/app/out/renderer/app/index.html', 'file:///d:/app/out/renderer/app/index.html'),
    ).toBe(false);
    expect(
      mod.isSamePage('file:///D:/App/out/renderer/app/index.html', 'file:///D:/app/out/renderer/app/index.html'),
    ).toBe(false);
    expect(mod.isSamePage('http://localhost:5173/App/index.html', 'http://localhost:5173/app/index.html')).toBe(false);
  });
});

describe('a load that is aborted', () => {
  it('is handled when the window was destroyed meanwhile, leaving no unhandled rejection', async () => {
    const seen: unknown[] = [];
    const on = (reason: unknown): void => void seen.push(reason);
    process.on('unhandledRejection', on);
    try {
      h.destroyOnLoad = true;
      h.load = () => Promise.reject(new Error('ERR_ABORTED (-3) loading the page'));
      mod.createSecureWindow('audio-test', {});
      await new Promise((r) => setTimeout(r, 20));
      expect(seen).toEqual([]);
    } finally {
      process.off('unhandledRejection', on);
    }
  });
});
