import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type * as HandleModule from '../../../src/main/ipc/handle';

const h = vi.hoisted(() => ({
  on: new Map<string, (e: unknown, ...a: unknown[]) => void>(),
  handle: new Set<string>(),
}));

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => '' },
  ipcMain: {
    handle: (channel: string) => {
      h.handle.add(channel);
    },
    on: (channel: string, fn: (e: unknown, ...a: unknown[]) => void) => {
      h.on.set(channel, fn);
    },
  },
}));

const rendererDir = join(tmpdir(), 'howdunnit-app', 'out', 'renderer');
const fileUrl = (...parts: string[]): string => pathToFileURL(join(rendererDir, ...parts)).href;
const from = (url: string, parent: unknown = null) => ({ senderFrame: { url, parent }, sender: { id: 1 } });

let mod: typeof HandleModule;
beforeEach(async () => {
  vi.restoreAllMocks(); // console.error spies from earlier tests must not leak their call counts
  vi.resetModules();
  h.on.clear();
  h.handle.clear();
  mod = await import('../../../src/main/ipc/handle');
  mod.setSenderPolicy({ devOrigin: null, rendererDir });
  mod.setWindowIds({ main: () => 1, bar: () => null });
});

const schema = z.tuple([z.literal('fmt'), z.number().int().max(10)]);
const listener = (channel: string) => h.on.get(channel)!;

describe('handleSend', () => {
  it('passes parsed arguments from one of our own pages', () => {
    const fn = vi.fn();
    mod.handleSend('settings:get', schema, fn);
    const event = from(fileUrl('overlay', 'index.html'));
    listener('settings:get')(event, 'fmt', 3);
    expect(fn).toHaveBeenCalledOnce();
    expect(fn).toHaveBeenCalledWith(event, 'fmt', 3);
    expect(mod.droppedSendCount('settings:get')).toBe(0);
  });

  it('drops a message from a foreign sender without running the handler', () => {
    const fn = vi.fn();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mod.handleSend('settings:set', schema, fn);
    const bad = [
      from('https://evil.example/index.html'),
      from(pathToFileURL(join(tmpdir(), 'elsewhere', 'x.html')).href),
      from(pathToFileURL(join(tmpdir(), 'howdunnit-app', 'out', 'renderer-evil', 'index.html')).href),
      from(fileUrl('overlay', 'index.html'), {}), // a subframe
      { senderFrame: null, sender: { id: 1 } },
    ];
    for (const e of bad) listener('settings:set')(e, 'fmt', 1);
    expect(fn).not.toHaveBeenCalled();
    expect(mod.droppedSendCount('settings:set')).toBe(bad.length);
    expect(log.mock.calls.map((c) => String(c[0]))).toEqual(['[ipc] settings:set dropped a message: sender']);
    expect(JSON.stringify(log.mock.calls)).not.toContain('fmt');
  });

  it('drops malformed arguments', () => {
    const fn = vi.fn();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mod.handleSend('meeting:stop', schema, fn);
    const e = from(fileUrl('overlay', 'index.html'));
    listener('meeting:stop')(e, 'fmt', 11);
    listener('meeting:stop')(e, 'other', 1);
    listener('meeting:stop')(e, 'fmt');
    listener('meeting:stop')(e, 'fmt', 1, 2);
    expect(fn).not.toHaveBeenCalled();
    expect(mod.droppedSendCount('meeting:stop')).toBe(4);
  });

  it('never throws into Electron when the handler throws', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mod.handleSend('meeting:status', schema, () => {
      throw new Error('C:\\secret\\path leaked');
    });
    expect(() => listener('meeting:status')(from(fileUrl('overlay', 'index.html')), 'fmt', 1)).not.toThrow();
    expect(mod.droppedSendCount('meeting:status')).toBe(1);
    expect(log.mock.calls).toEqual([['[ipc] meeting:status dropped a message: handler']]);
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
  });

  it('drops, without an unhandled rejection, when an async handler rejects', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      mod.handleSend('ask:start', schema, (async () => {
        throw new Error('C:\\secret\\path leaked');
      }) as () => void);
      expect(() => listener('ask:start')(from(fileUrl('overlay', 'index.html')), 'fmt', 1)).not.toThrow();
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).not.toHaveBeenCalled();
      expect(mod.droppedSendCount('ask:start')).toBe(1);
      expect(log.mock.calls).toEqual([['[ipc] ask:start dropped a message: handler']]);
      expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('logs the first drop of each reason once, and never the arguments', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mod.handleSend('ask:cancel', schema, vi.fn());
    const e = from(fileUrl('overlay', 'index.html'));
    for (let i = 0; i < 5; i++) listener('ask:cancel')(e, 'secret-looking-value', i);
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0][0])).toBe('[ipc] ask:cancel dropped a message: arguments');
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret-looking-value');
  });

  it('refuses a channel name that is already registered, in either wrapper', () => {
    mod.handleSend('answer:copy', schema, vi.fn());
    expect(() => mod.handleSend('answer:copy', schema, vi.fn())).toThrow(/registered twice/);
    mod.handle('reference:reveal', z.tuple([]), () => undefined);
    expect(() => mod.handleSend('reference:reveal', schema, vi.fn())).toThrow(/registered twice/);
    expect(() => mod.handle('answer:copy', z.tuple([]), () => undefined)).toThrow(/registered twice/);
  });

  it('lists its channels apart from the invoke channels', () => {
    mod.handleSend('reference:reveal', schema, vi.fn());
    mod.handle('models:list', z.tuple([]), () => undefined);
    expect(mod.registeredSendChannels()).toEqual(['reference:reveal']);
    expect(mod.registeredChannels()).toEqual(['models:list']);
    expect(mod.registeredSendSchema('reference:reveal')).toBe(schema);
  });
});
