import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../../src/shared/ipc-contract';
import { tempDir } from '../../helpers/temp';

const BAR = 2;
const h = vi.hoisted(() => ({
  dir: '',
  typedQuestion: vi.fn(),
  handle: new Map<string, (e: unknown, ...a: unknown[]) => unknown>(),
}));

vi.mock('electron', () => ({
  app: { getPath: () => h.dir, getVersion: () => '0', quit: vi.fn(), isPackaged: false, getAppPath: () => h.dir },
  BrowserWindow: class {
    static getAllWindows(): unknown[] {
      return [];
    }
  },
  ipcMain: { handle: (c: string, f: (e: unknown, ...a: unknown[]) => unknown) => void h.handle.set(c, f), on: vi.fn() },
  dialog: {},
  shell: {},
  clipboard: {},
  safeStorage: {},
}));
vi.mock('../../../src/main/services/llm/ai-sdk', () => ({ runAgent: vi.fn() }));
vi.mock('../../../src/main/services/ask/ask-stream', () => ({ streamAsk: async () => ({ kind: 'superseded' }) }));
vi.mock('../../../src/main/windows/overlay-id', () => ({ overlayWebContentsId: () => BAR, barExists: () => true }));
vi.mock('../../../src/main/services/registry', async (original) => ({
  ...(await original<object>()),
  getMeeting: () => ({
    status: () => ({ state: 'listening' }),
    projectId: () => 'aaaaaaaaaaaaaaaa',
    typedQuestion: h.typedQuestion,
  }),
}));

const rendererDir = join(tmpdir(), 'howdunnit-app', 'out', 'renderer');

beforeAll(async () => {
  h.dir = tempDir('howdunnit-typed-');
  const { registerIpc } = await import('../../../src/main/ipc');
  registerIpc();
  const { setSenderPolicy } = await import('../../../src/main/ipc/handle');
  setSenderPolicy({ devOrigin: null, rendererDir });
});

describe('a question typed on the bar, through the app’s own registration', () => {
  it('reaches the meeting, which counts it as the person being there', async () => {
    const url = pathToFileURL(join(rendererDir, 'overlay', 'index.html')).href;
    const event = { sender: { id: BAR, isDestroyed: () => false, send: vi.fn() }, senderFrame: { url, parent: null } };
    await h.handle.get(IPC.askStart)!(event, 'aaaaaaaaaaaaaaaa', 'where is the queue?', 7);
    expect(h.typedQuestion).toHaveBeenCalledExactlyOnceWith(BAR);
  });
});
