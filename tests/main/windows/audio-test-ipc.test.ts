import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MSG_AUDIO_TEST_MEETING } from '../../../src/shared/constants';
import { IPC } from '../../../src/shared/ipc-contract';

const TEST = 30;
const h = vi.hoisted(() => ({
  invoke: new Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>>(),
  state: {
    meeting: 'idle',
    bar: null as null | { isDestroyed(): boolean },
    sent: [] as [string, unknown][],
    sendThrows: false,
    windowUp: false,
    opened: [] as unknown[],
    destroyed: 0,
    now: 1_000,
  },
}));

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '', getVersion: () => '0', getAppPath: () => '' },
  ipcMain: {
    handle: (c: string, f: (e: unknown, ...a: unknown[]) => Promise<unknown>) => void h.invoke.set(c, f),
    on: () => undefined,
  },
}));
vi.mock('../../../src/main/services/registry', () => ({
  getMeeting: () => ({ status: () => ({ state: h.state.meeting }) }),
}));
vi.mock('../../../src/main/windows/overlay', () => ({ getOverlay: () => h.state.bar }));
vi.mock('../../../src/main/windows/audio-test-window', () => ({
  openAudioTestWindow: (o: unknown) => {
    h.state.opened.push(o);
    h.state.windowUp = true;
    return 30;
  },
  destroyAudioTestWindow: () => {
    h.state.windowUp = false;
    h.state.destroyed += 1;
  },
  audioTestWindowId: () => (h.state.windowUp ? 30 : null),
}));
vi.mock('../../../src/main/windows/main-window', () => ({
  mainWindowId: () => 10,
  getMainWindow: () => ({
    webContents: {
      send: (c: string, p: unknown) => {
        if (h.state.sendThrows) throw new Error('gone');
        h.state.sent.push([c, p]);
      },
    },
  }),
}));

const rendererDir = join(tmpdir(), 'howdunnit-app', 'out', 'renderer');
const page = (name: string) => pathToFileURL(join(rendererDir, name, 'index.html')).href;
const event = (id: number, name = 'app') => ({
  sender: { id, isDestroyed: () => false, send: vi.fn() },
  senderFrame: { url: page(name), parent: null },
});
const fromMain = () => event(10);
const fromBar = () => event(20, 'overlay');
const fromTest = () => event(TEST, 'audio-test');
const start = (e: unknown = fromMain(), over: object = {}) =>
  h.invoke.get(IPC.audioTest)!(e, { on: true, microphone: true, ...over });
const stop = (e: unknown = fromMain()) => h.invoke.get(IPC.audioTest)!(e, { on: false, microphone: false });
const reportCall = (e: unknown, r: object = { mic: 1, pc: 0, micError: false, pcError: false }) =>
  h.invoke.get(IPC.audioTestReport)!(e, r);

describe('the audio test channels', () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.useRealTimers();
    h.invoke.clear();
    Object.assign(h.state, {
      meeting: 'idle',
      bar: null,
      sent: [],
      sendThrows: false,
      windowUp: false,
      opened: [],
      destroyed: 0,
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const handle = await import('../../../src/main/ipc/handle');
    handle.setSenderPolicy({ devOrigin: null, rendererDir });
    handle.setWindowIds({ main: () => 10, bar: () => 20, test: () => (h.state.windowUp ? TEST : null) });
    (await import('../../../src/main/ipc/audio-test')).registerAudioTestIpc();
  });

  it('starts a test for the main window when no meeting is on: one hidden window, with the options', async () => {
    const reply = (await start(fromMain(), { micDeviceId: 'abc' })) as {
      granted: boolean;
      endsAt: number;
      testId: number;
    };
    expect(reply.granted).toBe(true);
    expect(reply.endsAt).toBeGreaterThan(Date.now());
    expect(h.state.opened).toEqual([{ microphone: true, micDeviceId: 'abc' }]);
  });

  it('keeps a device id out of a test that has no microphone', async () => {
    await start(fromMain(), { microphone: false, micDeviceId: 'abc' });
    expect(h.state.opened).toEqual([{ microphone: false, micDeviceId: null }]);
  });

  it('ends on request: the window is destroyed and nobody is told', async () => {
    await start();
    expect(await stop()).toBeUndefined();
    expect(h.state.windowUp).toBe(false);
    expect(h.state.sent).toEqual([]);
  });

  it.each(['starting', 'listening'])(
    'is refused while a meeting is %s, with a code and a sentence, and opens nothing',
    async (state) => {
      h.state.meeting = state;
      expect(await start()).toEqual({ granted: false, reason: 'meeting', message: MSG_AUDIO_TEST_MEETING });
      expect(h.state.opened).toEqual([]);
    },
  );

  it('is refused while a bar exists, and a destroyed bar does not count', async () => {
    h.state.bar = { isDestroyed: () => false };
    expect(((await start()) as { granted: boolean }).granted).toBe(false);
    h.state.bar = { isDestroyed: () => true };
    expect(((await start()) as { granted: boolean }).granted).toBe(true);
  });

  it('refuses start and stop from the bar, from the test window, from another page of ours and from a foreign page', async () => {
    await start();
    for (const e of [
      fromBar(),
      fromTest(),
      event(99),
      { sender: { id: 10 }, senderFrame: { url: 'https://evil.example/', parent: null } },
    ]) {
      await expect(start(e), 'start').rejects.toThrow();
      await expect(stop(e), 'stop').rejects.toThrow();
    }
    expect(h.state.opened).toHaveLength(1);
    expect(h.state.windowUp).toBe(true);
  });

  it('refuses bad arguments and leaves a running test as it was', async () => {
    await start();
    for (const args of [
      [],
      [true],
      [{}],
      [{ on: true }],
      [{ on: 'true', microphone: true }],
      [{ on: true, microphone: true, extra: 1 }],
      [{ on: false, microphone: false }, 1],
    ]) {
      await expect(h.invoke.get(IPC.audioTest)!(fromMain(), ...args), JSON.stringify(args)).rejects.toThrow(
        'invalid arguments',
      );
    }
    expect(h.state.windowUp).toBe(true);
  });

  it("passes the test window's report to the main window as an event, tagged with the test", async () => {
    const { testId } = (await start()) as { testId: number };
    await reportCall(fromTest(), { mic: 2, pc: null, micError: false, pcError: true, micFellBack: true });
    expect(h.state.sent).toEqual([
      [
        IPC.evAudioTestStatus,
        { running: true, testId, mic: 2, pc: null, micError: false, pcError: true, micFellBack: true },
      ],
    ]);
  });

  it('refuses the report from the main window, the bar and any other page, ', async () => {
    await start();
    for (const e of [fromMain(), fromBar(), event(99, 'audio-test')]) {
      await expect(reportCall(e), String((e as { sender: { id: number } }).sender.id)).rejects.toThrow();
    }
    expect(h.state.sent).toEqual([]);
  });

  it('refuses a report that holds anything but levels, flags and device names', async () => {
    await start();
    await expect(
      reportCall(fromTest(), { mic: 1, pc: 1, micError: false, pcError: false, frame: new ArrayBuffer(8) }),
    ).rejects.toThrow('invalid arguments');
    await expect(reportCall(fromTest(), { mic: 9, pc: 1, micError: false, pcError: false })).rejects.toThrow(
      'invalid arguments',
    );
    expect(h.state.sent).toEqual([]);
  });

  it('tells the main window when main ends the test, and survives a window that is already gone', async () => {
    const { audioTest } = await import('../../../src/main/windows/audio-test');
    const { testId } = (await start()) as { testId: number };
    audioTest().end('navigation');
    expect(h.state.sent).toEqual([[IPC.evAudioTestStatus, { running: false, testId, reason: 'navigation' }]]);
    expect(h.state.windowUp).toBe(false);
    await start();
    h.state.sendThrows = true;
    expect(() => audioTest().end('closed')).not.toThrow();
    expect(h.state.windowUp).toBe(false);
  });

  it('ends by itself after 30 seconds and tells the page', async () => {
    vi.useFakeTimers();
    const { testId } = (await start()) as { testId: number };
    vi.advanceTimersByTime(30_000);
    expect(h.state.windowUp).toBe(false);
    expect(h.state.sent).toEqual([[IPC.evAudioTestStatus, { running: false, testId, reason: 'timeout' }]]);
    vi.useRealTimers();
  });
});
