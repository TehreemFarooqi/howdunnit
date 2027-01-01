import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { pageMayRequest, refuseNameLookups, sealPageSession } from '../../../src/main/windows/page-network';
import { isSamePage } from '../../../src/main/windows/secure-window';
import { isTrustedFrame, isTrustedPage } from '../../../src/main/trusted-frame';

const pagesDir = resolve('out', 'renderer');
const inside = pathToFileURL(resolve(pagesDir, 'app', 'index.html')).href;
const packaged = { pagesDir, development: false };

describe('what a page may request', () => {
  it.each([inside, `${inside}?theme=dark#general`, 'data:image/png;base64,AAAA'])('is let through: %s', (url) => {
    expect(pageMayRequest(url, packaged)).toBe(true);
  });

  it.each([
    'https://example.com/',
    'http://127.0.0.1:8000/',
    'ws://127.0.0.1:8000/',
    'devtools://devtools/bundled/inspector.html',
    'blob:file:///0b0e0c0a-0000-0000-0000-000000000000',
    pathToFileURL(resolve(pagesDir, '..', 'main', 'index.js')).href,
    `${pathToFileURL(pagesDir).href}-beside/a.png`,
    `${pathToFileURL(pagesDir).href}/%2e%2e/main/index.js`,
    `${pathToFileURL(pagesDir).href}/..%2Fmain%2Findex.js`,
    inside.replace('file://', 'file://host.invalid'),
    'file://127.0.0.1/share/x.png',
    'file:////host.invalid/share/x.png',
    'not an address',
  ])('is cancelled: %s', (url) => {
    expect(pageMayRequest(url, packaged)).toBe(false);
  });

  // Windows only: a path of this form names a computer there.
  it.runIf(process.platform === 'win32')('lets an app that lies on a network path show its own pages only', () => {
    const shared = '\\\\host.invalid\\share\\app\\out\\renderer';
    const own = pathToFileURL(`${shared}\\app\\index.html`).href;
    const o = { pagesDir: shared, development: false };
    expect(pageMayRequest(own, o)).toBe(true);
    for (const url of [
      own.replace('host.invalid', 'other.invalid'),
      own.replace('/share/', '/elsewhere/'),
      own.replace('file://host.invalid', 'file:////host.invalid'),
      inside,
    ])
      expect(pageMayRequest(url, o), url).toBe(false);
    // The rule for which frame is the app's, and the one for which page is the same, say the same of them.
    const policy = { devOrigin: null, rendererDir: shared };
    expect(isTrustedPage(own, 'file://host.invalid', policy)).toBe(true);
    expect(isSamePage(`${own}?theme=dark`, own)).toBe(true);
    for (const url of [own.replace('host.invalid', 'other.invalid'), own.replace('file://host', 'file:////host')]) {
      expect(isTrustedFrame({ url, parent: null }, policy), url).toBe(false);
      expect(isSamePage(url, own), url).toBe(false);
    }
  });

  it('lets the developer tools and the dev server through in development only', () => {
    const dev = { pagesDir, development: true, devUrl: 'http://localhost:5173' };
    for (const url of ['devtools://devtools/x', 'http://localhost:5173/app/index.html', 'ws://localhost:5173/'])
      expect(pageMayRequest(url, dev), url).toBe(true);
    expect(pageMayRequest('http://localhost:5174/', dev)).toBe(false);
    expect(pageMayRequest('https://example.com/', dev)).toBe(false);
    expect(pageMayRequest('http://localhost:5173/', packaged)).toBe(false);
  });
});

describe('sealing the pages’ session', () => {
  function session() {
    let listener!: (d: { url: string }, done: (r: { cancel: boolean }) => void) => void;
    return {
      setProxy: vi.fn(async () => undefined),
      webRequest: { onBeforeRequest: (f: typeof listener) => void (listener = f) },
      cancels: (url: string): boolean => {
        let cancel = false;
        listener({ url }, (r) => (cancel = r.cancel));
        return cancel;
      },
    };
  }

  it('sends every connection to a proxy that leads nowhere, loopback included, and cancels the rest', async () => {
    const s = session();
    await sealPageSession(s, packaged);
    expect(s.setProxy).toHaveBeenCalledWith({ proxyRules: 'http://127.0.0.1:1', proxyBypassRules: '<-loopback>' });
    expect(s.cancels('https://example.com/')).toBe(true);
    expect(s.cancels(inside)).toBe(false);
  });

  it('sets no proxy when the pages come from the dev server', async () => {
    const s = session();
    await sealPageSession(s, { pagesDir, development: true, devUrl: 'http://localhost:5173' });
    expect(s.setProxy).not.toHaveBeenCalled();
    expect(s.cancels('https://example.com/')).toBe(true);
  });
});

describe('name lookups of the app’s Chromium', () => {
  const added = (o: Parameters<typeof refuseNameLookups>[1]) => {
    const appendSwitch = vi.fn();
    refuseNameLookups({ appendSwitch }, o);
    return appendSwitch.mock.calls;
  };

  it('are all refused, unless the pages come from the dev server', () => {
    expect(added(packaged)).toEqual([['host-resolver-rules', 'MAP * 0.0.0.0, EXCLUDE 127.0.0.1']]);
    expect(added({ pagesDir, development: true })).toHaveLength(1);
    expect(added({ pagesDir, development: true, devUrl: 'http://localhost:5173' })).toEqual([]);
  });
});
