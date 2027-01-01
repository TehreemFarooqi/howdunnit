import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { IPC } from '../../../src/shared/ipc-contract';

const h = vi.hoisted(() => ({
  handle: new Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>>(),
  stream: null as unknown as Mock<(...a: unknown[]) => unknown>,
}));

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '', getVersion: () => '0', getAppPath: () => '' },
  ipcMain: {
    on: () => undefined,
    handle: (c: string, f: (e: unknown, ...a: unknown[]) => Promise<unknown>) => void h.handle.set(c, f),
  },
  BrowserWindow: class {
    static getAllWindows(): unknown[] {
      return [];
    }
  },
  dialog: {},
  shell: {},
  clipboard: {},
  safeStorage: {},
}));
// The channel hands the question to the answer stream; what the stream does with it is not what this file tests.
vi.mock('../../../src/main/services/ask/ask-stream', () => ({ streamAsk: (...a: unknown[]) => h.stream(...a) }));

// A typed question on the bar is about the meeting's project, whatever project id the bar's page sent.
describe('ask:start and the meeting project', () => {
  const MAIN = 1;
  const BAR = 2;
  const rendererDir = join(tmpdir(), 'howdunnit-app', 'out', 'renderer');
  const page = (name: string) => pathToFileURL(join(rendererDir, name, 'index.html')).href;
  const event = (id: number, name: string) => ({
    sender: { id, isDestroyed: () => false, send: vi.fn() },
    senderFrame: { url: page(name), parent: null },
  });

  let state: 'idle' | 'starting' | 'listening' | 'error';
  let meetingProject: string | null;
  let stream: Mock<(...a: unknown[]) => unknown>;
  let typed: Mock<(senderId: number) => void>;

  beforeEach(async () => {
    vi.resetModules();
    h.handle.clear();
    state = 'listening';
    meetingProject = 'aaaaaaaaaaaaaaaa';
    stream = vi.fn(async () => ({ kind: 'superseded' }));
    h.stream = stream;
    const handleMod = await import('../../../src/main/ipc/handle');
    handleMod.setSenderPolicy({ devOrigin: null, rendererDir });
    handleMod.setWindowIds({ main: () => MAIN, bar: () => BAR });
    const mod = await import('../../../src/main/ipc/ask');
    typed = vi.fn();
    mod.registerAskIpc(() => ({ overlayId: BAR, state, projectId: meetingProject, typedQuestion: typed }));
  });

  const A = 'aaaaaaaaaaaaaaaa';
  const B = 'bbbbbbbbbbbbbbbb';
  const ask = (e: unknown, project: string) => h.handle.get(IPC.askStart)!(e, project, 'where is the queue?', 7);
  const projectOfCall = () => (stream.mock.calls.at(-1)![1] as { projectId: string }).projectId;

  it('uses the meeting project from the bar, both for the active project changed to B and for A itself', async () => {
    await ask(event(BAR, 'overlay'), B);
    expect(projectOfCall()).toBe(A);
    await ask(event(BAR, 'overlay'), A);
    expect(projectOfCall()).toBe(A);
  });

  it('applies while the meeting is starting too', async () => {
    state = 'starting';
    await ask(event(BAR, 'overlay'), B);
    expect(projectOfCall()).toBe(A);
  });

  it('leaves a typed question from the main window as it was sent', async () => {
    await ask(event(MAIN, 'app'), B);
    expect(projectOfCall()).toBe(B);
  });

  it('says of a question typed during a meeting, from either window, that it belongs to one', async () => {
    const flag = () => (stream.mock.calls.at(-1)![1] as { inMeeting?: boolean }).inMeeting;
    await ask(event(BAR, 'overlay'), A);
    expect(flag()).toBe(true);
    await ask(event(MAIN, 'app'), B);
    expect(flag()).toBe(true);
    state = 'idle';
    await ask(event(MAIN, 'app'), B);
    expect(flag()).toBe(false);
  });

  it('tells the meeting which window a question was typed in', async () => {
    await ask(event(BAR, 'overlay'), A);
    expect(typed).toHaveBeenCalledExactlyOnceWith(BAR);
  });

  it('leaves a typed question from the bar as sent when no meeting is on', async () => {
    state = 'idle';
    meetingProject = null;
    await ask(event(BAR, 'overlay'), B);
    expect(projectOfCall()).toBe(B);
  });
});
