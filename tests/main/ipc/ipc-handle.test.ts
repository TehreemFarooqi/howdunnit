import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type * as HandleModule from '../../../src/main/ipc/handle';
import { cleanIpcError } from '../../../src/renderer/common/format';

// What did not happen, and the code a person can report: the channel and the error's name.
const REPORTED = /answer:copy Error\.$/;

const h = vi.hoisted(() => ({
  handlers: new Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>>(),
  packaged: false,
  failHandle: false,
}));

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return h.packaged;
    },
    getAppPath: () => '',
  },
  ipcMain: {
    handle: (channel: string, fn: (e: unknown, ...a: unknown[]) => Promise<unknown>) => {
      if (h.failHandle) throw new Error('Attempted to register a second handler');
      h.handlers.set(channel, fn);
    },
  },
}));

const rendererDir = join(tmpdir(), 'howdunnit-app', 'out', 'renderer');
const policy = { devOrigin: 'http://localhost:5173', rendererDir };
const fileUrl = (...parts: string[]): string => pathToFileURL(join(rendererDir, ...parts)).href;
const top = (url: string) => ({ senderFrame: { url, parent: null }, sender: { id: 1 } });

let mod: typeof HandleModule;

beforeEach(async () => {
  vi.resetModules();
  h.handlers.clear();
  h.packaged = false;
  h.failHandle = false;
  vi.stubEnv('ELECTRON_RENDERER_URL', '');
  mod = await import('../../../src/main/ipc/handle');
  mod.setSenderPolicy(policy);
  mod.setWindowIds({ main: () => 1, bar: () => null });
});

function register(fn = vi.fn((_e: unknown, text: string, n: number) => `${text}:${n}`)) {
  mod.handle('answer:copy', z.tuple([z.string().max(5), z.number()]), fn as never);
  return { fn, call: (event: unknown, ...args: unknown[]) => h.handlers.get('answer:copy')!(event, ...args) };
}

describe('sender check', () => {
  it('accepts the top frame of a packaged page (file under out/renderer)', async () => {
    const { call } = register();
    await expect(call(top(fileUrl('overlay', 'index.html')), 'ab', 1)).resolves.toBe('ab:1');
    await expect(call(top(fileUrl('app', 'index.html') + '#x'), 'ab', 2)).resolves.toBe('ab:2');
  });

  it('accepts the dev-server origin', async () => {
    const { call } = register();
    await expect(call(top('http://localhost:5173/app/index.html'), 'ab', 1)).resolves.toBe('ab:1');
  });

  it('rejects a foreign origin, another dev port and a remote page', async () => {
    const { call, fn } = register();
    for (const url of ['https://evil.example/', 'http://localhost:5174/x', 'http://127.0.0.1:5173/x']) {
      await expect(call(top(url), 'ab', 1)).rejects.toThrow(/sender not allowed/);
    }
    expect(fn).not.toHaveBeenCalled();
  });

  it('rejects a sibling folder that merely shares the prefix, and ".." escapes', async () => {
    const { call } = register();
    const sibling = pathToFileURL(join(tmpdir(), 'howdunnit-app', 'out', 'renderer-evil', 'x.html')).href;
    await expect(call(top(sibling), 'ab', 1)).rejects.toThrow(/sender not allowed/);
    const escape = fileUrl('overlay') + '/../../../../secret.html';
    await expect(call(top(escape), 'ab', 1)).rejects.toThrow(/sender not allowed/);
    await expect(call(top(pathToFileURL(rendererDir).href), 'ab', 1)).rejects.toThrow(/sender not allowed/);
  });

  it('rejects a subframe even when its URL is one of our pages', async () => {
    const { call } = register();
    const sub = { senderFrame: { url: fileUrl('overlay', 'index.html'), parent: {} } };
    await expect(call(sub, 'ab', 1)).rejects.toThrow(/sender not allowed/);
  });

  it('rejects a missing sender frame', async () => {
    const { call } = register();
    await expect(call({ senderFrame: null }, 'ab', 1)).rejects.toThrow(/sender not allowed/);
    await expect(call({}, 'ab', 1)).rejects.toThrow(/sender not allowed/);
  });

  it('ignores the dev origin when none is configured (packaged build)', async () => {
    mod.setSenderPolicy({ devOrigin: null, rendererDir });
    const { call } = register();
    await expect(call(top('http://localhost:5173/x'), 'ab', 1)).rejects.toThrow(/sender not allowed/);
  });
});

describe('argument check', () => {
  const ok = top(fileUrl('overlay', 'index.html'));

  it('rejects wrong types, too many, too few and over-long arguments without calling the handler', async () => {
    const { call, fn } = register();
    await expect(call(ok, 5, 1)).rejects.toThrow(/invalid arguments/);
    await expect(call(ok, 'ab')).rejects.toThrow(/invalid arguments/);
    await expect(call(ok, 'ab', 1, 'extra')).rejects.toThrow(/invalid arguments/);
    await expect(call(ok, 'abcdefgh', 1)).rejects.toThrow(/invalid arguments/);
    expect(fn).not.toHaveBeenCalled();
  });

  it('does not echo the rejected value in the error', async () => {
    const { call } = register();
    await expect(call(ok, 'sk-secret-value', 1)).rejects.not.toThrow(/sk-secret-value/);
  });
});

describe('errors from a handler', () => {
  const ok = top(fileUrl('overlay', 'index.html'));

  it('reaches the caller as what failed and a code, and neither that nor the log has its message or a path', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { call } = register(
      vi.fn(() => {
        throw new Error('C:\\Users\\me\\x EPERM');
      }),
    );
    const err = await call(ok, 'ab', 1).catch((e: Error) => e);
    expect((err as Error).message).toMatch(REPORTED);
    expect((err as Error).message).not.toMatch(/Users|EPERM|C:/);
    const logged = log.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(logged).toContain('[ipc] answer:copy failed: Error');
    expect(logged).not.toMatch(/Users|EPERM|C:/);
    log.mockRestore();
  });

  it('shows the renderer nothing but a code for a provider error that carries a key and the raw response body', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const secret = 'sk-secret-value-0123456789';
    const body =
      '{"error":{"message":"Invalid key sk-secret-value-0123456789 for the request to https://api.example.test/v1"}}';
    const { call } = register(
      vi.fn(() => {
        throw Object.assign(new Error(`401 ${body}`), {
          status: 401,
          responseBody: body,
          requestBodyValues: { key: secret },
        });
      }),
    );
    const err = (await call(ok, 'ab', 1).catch((e: Error) => e)) as Error;
    // What the renderer shows is what its own error cleaner makes of the rejection Electron sends across.
    const shown = cleanIpcError(new Error(`Error invoking remote method 'answer:copy': Error: ${err.message}`));
    expect(shown).toMatch(REPORTED);
    expect(shown).not.toContain(secret);
    expect(JSON.stringify(err)).not.toContain(secret);
    expect(log.mock.calls.map((c) => c.join(' ')).join('\n')).not.toContain(secret);
    log.mockRestore();
  });

  it('logs and shows a string errno code, still without the message', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { call } = register(
      vi.fn(() => {
        throw Object.assign(new Error('EPERM: operation not permitted, open C:\\Users\\me\\settings.json'), {
          code: 'EPERM',
        });
      }),
    );
    await expect(call(ok, 'ab', 1)).rejects.toThrow(/\(EPERM\)/);
    const logged = log.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(logged).toContain('EPERM');
    expect(logged).not.toMatch(/Users|settings\.json|operation/);
    log.mockRestore();
  });

  it('keeps the text of an async UserFacingError', async () => {
    const { UserFacingError } = await import('../../../src/main/ipc/user-facing-error');
    const { call } = register(
      vi.fn(async () => {
        throw new UserFacingError('Index this project first.');
      }) as never,
    );
    await expect(call(ok, 'ab', 1)).rejects.toThrow('Index this project first.');
  });

  it('keeps the text of a synchronous UserFacingError', async () => {
    const { UserFacingError } = await import('../../../src/main/ipc/user-facing-error');
    const sync = register(
      vi.fn(() => {
        throw new UserFacingError('Unknown project.');
      }) as never,
    );
    await expect(sync.call(ok, 'ab', 1)).rejects.toThrow('Unknown project.');
  });
});

describe('errors reaching the caller carry no cause', () => {
  const ok = top(fileUrl('overlay', 'index.html'));
  it('neither the reworded error nor a UserFacingError message has a cause', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { UserFacingError } = await import('../../../src/main/ipc/user-facing-error');
    const generic = register(
      vi.fn(() => {
        throw new Error('raw text');
      }) as never,
    );
    const g = (await generic.call(ok, 'ab', 1).catch((e: Error) => e)) as Error;
    expect(g.message).toMatch(REPORTED);
    expect(g.cause).toBeUndefined();
    mod.registeredChannels(); // keep one registration per module instance
    log.mockRestore();
    vi.resetModules();
    h.handlers.clear();
    mod = await import('../../../src/main/ipc/handle');
    mod.setSenderPolicy(policy);
    mod.setWindowIds({ main: () => 1, bar: () => null });
    const { UserFacingError: Ufe } = await import('../../../src/main/ipc/user-facing-error');
    const friendly = register(
      vi.fn(() => {
        throw new Ufe('Unknown project.');
      }) as never,
    );
    const u = (await friendly.call(ok, 'ab', 1).catch((e: Error) => e)) as Error;
    expect(u.message).toBe('Unknown project.');
    expect(u.cause).toBeUndefined();
    void UserFacingError;
  });
});

describe('registry', () => {
  it('records channels and their schema, and refuses a second registration', () => {
    const schema = z.tuple([]);
    mod.handle('settings:get', schema, () => 1);
    expect(mod.registeredChannels()).toEqual(['settings:get']);
    expect(mod.registeredSchema('settings:get')).toBe(schema);
    expect(() => mod.handle('settings:get', schema, () => 2)).toThrow(/twice/);
  });
});

describe('registry when ipcMain refuses', () => {
  it('does not record a channel that ipcMain.handle rejected', () => {
    h.failHandle = true;
    expect(() => mod.handle('settings:get', z.tuple([]), () => 1)).toThrow();
    expect(mod.registeredChannels()).toEqual([]);
  });
});

describe('defaultSenderPolicy', () => {
  it('trusts the http origin of the dev server when unpackaged', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173/some/path');
    expect(mod.defaultSenderPolicy().devOrigin).toBe('http://localhost:5173');
  });

  it('has no dev origin when the variable is unset', () => {
    expect(mod.defaultSenderPolicy().devOrigin).toBeNull();
  });

  it('has no dev origin in a packaged build even if the variable is set', () => {
    h.packaged = true;
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173');
    expect(mod.defaultSenderPolicy().devOrigin).toBeNull();
  });

  it('refuses a dev url whose origin is opaque or whose scheme is not http(s)', () => {
    for (const value of [
      'file:///C:/x/index.html',
      'data:text/html,hi',
      'about:blank',
      'ftp://localhost/',
      'not a url',
    ]) {
      vi.stubEnv('ELECTRON_RENDERER_URL', value);
      expect(mod.defaultSenderPolicy().devOrigin, value).toBeNull();
    }
  });
});
