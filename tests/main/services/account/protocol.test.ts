import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  findHandBackArg,
  listenForOpenUrl,
  registerAccountProtocol,
} from '../../../../src/main/services/account/protocol';

describe('account protocol', () => {
  it('finds the hand-back link among launch arguments', () => {
    expect(findHandBackArg(['a.exe', 'howdunnit://signed-in?x'])).toBe('howdunnit://signed-in?x');
    expect(findHandBackArg(['a.exe', '--x'])).toBeNull();
  });
  it('takes only an argument that starts with the scheme exactly', () => {
    expect(findHandBackArg(['a.exe', 'HOWDUNNIT://x', ' howdunnit://x', 'https://howdunnit://x'])).toBeNull();
  });
  it('registers the packaged app for howdunnit://', () => {
    const app = { setAsDefaultProtocolClient: vi.fn(() => true) };
    registerAccountProtocol(app, { isPackaged: true, execPath: 'C:\\h.exe', argv: ['C:\\h.exe'] });
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledWith('howdunnit');
  });
  it('registers a development run with its executable and entry script', () => {
    const app = { setAsDefaultProtocolClient: vi.fn(() => true) };
    // An absolute entry for this system. path.resolve leaves it unchanged, and joins a foreign shape onto the working directory.
    const entry = process.platform === 'win32' ? 'D:\\x\\out\\main\\index.js' : '/x/out/main/index.js';
    registerAccountProtocol(app, {
      isPackaged: false,
      execPath: 'C:\\electron.exe',
      argv: ['C:\\electron.exe', entry],
    });
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledWith('howdunnit', 'C:\\electron.exe', [resolve(entry)]);
  });
  it('a development run without an entry script registers nothing', () => {
    const app = { setAsDefaultProtocolClient: vi.fn(() => true) };
    expect(registerAccountProtocol(app, { isPackaged: false, execPath: 'C:\\e.exe', argv: ['C:\\e.exe'] })).toBe(false);
    expect(app.setAsDefaultProtocolClient).not.toHaveBeenCalled();
  });
  it('a development run whose first argument is an option registers nothing', () => {
    for (const first of ['--inspect', '-r', '--remote-debugging-port=9222']) {
      const app = { setAsDefaultProtocolClient: vi.fn(() => true) };
      expect(
        registerAccountProtocol(app, { isPackaged: false, execPath: 'C:\\e.exe', argv: ['C:\\e.exe', first] }),
      ).toBe(false);
      expect(app.setAsDefaultProtocolClient, first).not.toHaveBeenCalled();
    }
  });
});

describe('the link macOS hands to the running app', () => {
  function listen(when = { flavourOn: true, platform: 'darwin' }) {
    let open: ((event: { preventDefault(): void }, url: string) => void) | undefined;
    const app = {
      on: vi.fn((_event: 'open-url', listener: NonNullable<typeof open>) => {
        open = listener;
      }),
    };
    const attach = listenForOpenUrl(app, when);
    const send = (url: string) => {
      const preventDefault = vi.fn();
      open?.({ preventDefault }, url);
      return preventDefault;
    };
    return { app, attach, send };
  }

  it('reaches the receiver when it arrives after the receiver is there', () => {
    const t = listen();
    const receive = vi.fn();
    t.attach(receive);
    expect(receive).not.toHaveBeenCalled();
    const prevented = t.send('howdunnit://signed-in?a');
    expect(receive.mock.calls).toEqual([['howdunnit://signed-in?a']]);
    expect(prevented).toHaveBeenCalledOnce();
  });

  it('is held until the receiver is there, and handed over once', () => {
    const t = listen();
    expect(t.send('howdunnit://signed-in?a')).toHaveBeenCalledOnce();
    const receive = vi.fn();
    t.attach(receive);
    expect(receive.mock.calls).toEqual([['howdunnit://signed-in?a']]);
    const again = vi.fn();
    t.attach(again);
    expect(again).not.toHaveBeenCalled();
  });

  it('holds the newest only', () => {
    const t = listen();
    t.send('howdunnit://signed-in?old');
    t.send('howdunnit://signed-in?new');
    const receive = vi.fn();
    t.attach(receive);
    expect(receive.mock.calls).toEqual([['howdunnit://signed-in?new']]);
  });

  it('ignores another scheme, which does not replace a held link', () => {
    const t = listen();
    t.send('howdunnit://signed-in?a');
    const prevented = t.send('https://example.test/howdunnit://x');
    expect(prevented).not.toHaveBeenCalled();
    const receive = vi.fn();
    t.attach(receive);
    t.send('file:///x');
    expect(receive.mock.calls).toEqual([['howdunnit://signed-in?a']]);
  });

  it.each([
    ['the free flavour', { flavourOn: false, platform: 'darwin' }],
    ['Windows', { flavourOn: true, platform: 'win32' }],
    ['Linux', { flavourOn: true, platform: 'linux' }],
  ])('%s listens for nothing', (_name, when) => {
    const t = listen(when);
    const receive = vi.fn();
    t.attach(receive);
    expect(t.app.on).not.toHaveBeenCalled();
    expect(receive).not.toHaveBeenCalled();
  });
});
