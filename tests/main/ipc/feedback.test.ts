import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CHANNEL_AUDIENCE, INVOKE_ARGS, IPC } from '../../../src/shared/ipc-contract';
import { NOT_FROM_THIS_WINDOW } from '../../../src/main/ipc/handle';

const h = vi.hoisted(() => ({ handle: new Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>>() }));

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '', getVersion: () => '0', getAppPath: () => '' },
  ipcMain: {
    on: () => undefined,
    handle: (c: string, f: (e: unknown, ...a: unknown[]) => Promise<unknown>) => void h.handle.set(c, f),
  },
}));

const MAIN = 1;
const BAR = 2;
const TEST = 3;
const rendererDir = join(tmpdir(), 'howdunnit-app', 'out', 'renderer');
const page = (name: string) => pathToFileURL(join(rendererDir, name, 'index.html')).href;
const event = (id: number, url = page('app')) => ({
  sender: { id },
  senderFrame: { url, parent: null },
});
const ID = '0b6f8a7e-3c1d-4f5a-9e2b-7d4c1a2b3c4d';
const KNOWN = {
  id: ID,
  question: 'Where is it?',
  answer: 'Here.',
  notFound: false,
  model: 'claude-sonnet-5-5',
  answeredAt: 1,
};

let send: ReturnType<typeof vi.fn>;
const invoke = (e: unknown, ...a: unknown[]) => h.handle.get(IPC.answerFeedback)!(e, ...a);

beforeEach(async () => {
  vi.resetModules();
  h.handle.clear();
  send = vi.fn(async () => undefined);
  const handleMod = await import('../../../src/main/ipc/handle');
  handleMod.setSenderPolicy({ devOrigin: null, rendererDir });
  handleMod.setWindowIds({ main: () => MAIN, bar: () => BAR, test: () => TEST });
  const mod = await import('../../../src/main/ipc/feedback');
  mod.registerFeedbackIpc({ log: { get: (id) => (id === ID ? KNOWN : undefined) }, send: send as never });
});

describe('answer:feedback', () => {
  it('is open to the main window and the bar, and to nothing else', async () => {
    expect(CHANNEL_AUDIENCE[IPC.answerFeedback]).toBe('either');
    await invoke(event(MAIN), ID, 'up');
    await invoke(event(BAR, page('overlay')), ID, 'down');
    expect(send).toHaveBeenCalledTimes(2);
    send.mockClear();
    await expect(invoke(event(TEST, page('audio-test')), ID, 'up')).rejects.toThrow(NOT_FROM_THIS_WINDOW);
    await expect(invoke(event(99), ID, 'up')).rejects.toThrow(NOT_FROM_THIS_WINDOW);
    await expect(invoke(event(MAIN, 'https://evil.example/'), ID, 'up')).rejects.toThrow(/sender not allowed/);
    expect(send).not.toHaveBeenCalled();
  });

  it('sends the recorded answer with the rating, and nothing the window supplied', async () => {
    await invoke(event(MAIN), ID, 'down');
    expect(send).toHaveBeenCalledWith(KNOWN, 'down');
  });

  it.each([
    ['an id that is not a lower-case UUID', ['not-an-id', 'up']],
    ['an upper-case id', [ID.toUpperCase(), 'up']],
    ['a rating that is not up or down', [ID, 'meh']],
    ['no rating', [ID]],
    ['text of its own as a third argument', [ID, 'up', 'my own question']],
  ])('refuses %s without sending', async (_name, args) => {
    await expect(invoke(event(MAIN), ...args)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    expect(INVOKE_ARGS[IPC.answerFeedback].safeParse(args).success).toBe(false);
  });

  it('refuses an id main never issued, with a fixed sentence, without sending', async () => {
    await expect(invoke(event(MAIN), '11111111-1111-4111-8111-111111111111', 'up')).rejects.toThrow(
      'This answer can no longer be rated.',
    );
    expect(send).not.toHaveBeenCalled();
  });

  it('passes a failed send on as a failure', async () => {
    send.mockRejectedValueOnce(new Error('x'));
    await expect(invoke(event(MAIN), ID, 'up')).rejects.toThrow();
  });
});
