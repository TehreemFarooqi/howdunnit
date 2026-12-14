import { describe, expect, it, vi } from 'vitest';
import { findHandBackArg, registerAccountProtocol } from '../../../../src/main/services/account/protocol';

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
    registerAccountProtocol(app, {
      isPackaged: false,
      execPath: 'C:\\electron.exe',
      argv: ['C:\\electron.exe', 'D:\\x\\out\\main\\index.js'],
    });
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledWith('howdunnit', 'C:\\electron.exe', [
      'D:\\x\\out\\main\\index.js',
    ]);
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
