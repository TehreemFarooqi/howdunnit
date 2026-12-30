import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NOT_FROM_THIS_WINDOW, setSenderPolicy, setWindowIds } from '../../../src/main/ipc/handle';
import { notifyUpdateChanged, registerUpdateIpc } from '../../../src/main/ipc/updates';
import { CHANNEL_AUDIENCE, IPC, UPDATE_CHANNELS } from '../../../src/shared/ipc-contract';

const h = vi.hoisted(() => ({
  invoke: new Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>>(),
  windows: [] as { webContents: { id: number; send: (...a: unknown[]) => void }; isDestroyed(): boolean }[],
}));

vi.mock('electron', () => ({
  app: { isPackaged: false },
  BrowserWindow: { getAllWindows: () => h.windows },
  ipcMain: { handle: (c: string, f: (e: unknown, ...a: unknown[]) => Promise<unknown>) => void h.invoke.set(c, f) },
}));
vi.mock('../../../src/main/windows/main-window', () => ({ mainWindowId: () => 10 }));

const rendererDir = join(tmpdir(), 'howdunnit-app', 'out', 'renderer');
const event = (senderId: number) => ({
  sender: { id: senderId },
  senderFrame: { url: pathToFileURL(join(rendererDir, 'app', 'index.html')).href, parent: null },
});
const STATUS = { state: 'ready', version: '2.0.0', lastCheckAt: 5 } as const;
const updates = { status: vi.fn(() => STATUS), restart: vi.fn(() => ({ ok: true }) as const) };
const call = (channel: string, from: number, ...args: unknown[]) => h.invoke.get(channel)!(event(from), ...args);

registerUpdateIpc(updates);

beforeEach(() => {
  setSenderPolicy({ devOrigin: null, rendererDir });
  setWindowIds({ main: () => 10, bar: () => 20 });
  updates.status.mockClear();
  updates.restart.mockClear();
  h.windows.length = 0;
});

describe('the update channels', () => {
  it('are two, and both are for the main window alone', async () => {
    expect([...UPDATE_CHANNELS]).toEqual(['update:status', 'update:restart']);
    for (const c of UPDATE_CHANNELS) {
      expect(CHANNEL_AUDIENCE[c]).toBe('main');
      await expect(call(c, 20)).rejects.toThrow(NOT_FROM_THIS_WINDOW);
    }
    expect(updates.status).not.toHaveBeenCalled();
    expect(updates.restart).not.toHaveBeenCalled();
  });

  it('answer the main window', async () => {
    await expect(call(IPC.updateStatus, 10)).resolves.toEqual(STATUS);
    await expect(call(IPC.updateRestart, 10)).resolves.toEqual({ ok: true });
  });

  it('take no argument, so a page can name no address, version or file', async () => {
    for (const c of UPDATE_CHANNELS)
      await expect(call(c, 10, 'https://evil.example.test/releases.json')).rejects.toThrow(/invalid arguments/);
    expect(updates.restart).not.toHaveBeenCalled();
  });

  it('a change is told to the main window only, with nothing in it', () => {
    const main = vi.fn();
    const bar = vi.fn();
    h.windows.push(
      { webContents: { id: 10, send: main }, isDestroyed: () => false },
      { webContents: { id: 20, send: bar }, isDestroyed: () => false },
    );
    notifyUpdateChanged();
    expect(main.mock.calls).toEqual([[IPC.evUpdateChanged]]);
    expect(bar).not.toHaveBeenCalled();
  });
});
