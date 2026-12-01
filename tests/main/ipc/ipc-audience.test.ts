import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { barSettingsView } from '../../../src/shared/bar-settings';
import { DEFAULT_SETTINGS } from '../../../src/shared/constants';
import { CHANNEL_AUDIENCE, INVOKE_ARGS, IPC, SEND_ARGS } from '../../../src/shared/ipc-contract';
import type * as HandleModule from '../../../src/main/ipc/handle';
import { NOT_FROM_THIS_WINDOW } from '../../../src/main/ipc/handle';

// Which window may call which channel. The table is CHANNEL_AUDIENCE; these tests are driven by it, so a channel added to it is covered
// without editing this file.

const h = vi.hoisted(() => ({
  invoke: new Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>>(),
  send: new Map<string, (e: unknown, ...a: unknown[]) => void>(),
  patches: [] as unknown[],
}));

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '', getVersion: () => '0', getAppPath: () => '' },
  ipcMain: {
    handle: (c: string, f: (e: unknown, ...a: unknown[]) => Promise<unknown>) => void h.invoke.set(c, f),
    on: (c: string, f: (e: unknown, ...a: unknown[]) => void) => void h.send.set(c, f),
  },
}));
vi.mock('../../../src/main/services/config/settings-patch', () => ({
  applySettingsPatch: async (patch: unknown) => {
    h.patches.push(patch);
    return (await import('../../../src/shared/constants')).DEFAULT_SETTINGS;
  },
}));
vi.mock('../../../src/main/services/config/settings', () => ({ settings: () => ({ get: () => ({}) }) }));
vi.mock('../../../src/main/services/config/secrets', () => ({
  setSecret: async (id: string) => void h.patches.push({ secret: id }),
  secretsStatus: () => ({}),
}));

const rendererDir = join(tmpdir(), 'howdunnit-app', 'out', 'renderer');
const page = (name: string) => pathToFileURL(join(rendererDir, name, 'index.html')).href;
const event = (senderId: number, name = 'app') => ({
  sender: { id: senderId, isDestroyed: () => false, send: vi.fn() },
  senderFrame: { url: page(name), parent: null },
});

let mainId: number | null = 10;
let barId: number | null = 20;
let testId: number | null = 30;
let mod: typeof HandleModule;
const REFUSED = NOT_FROM_THIS_WINDOW;

beforeEach(async () => {
  vi.resetModules();
  h.invoke.clear();
  h.send.clear();
  h.patches.length = 0;
  mainId = 10;
  barId = 20;
  testId = 30;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  mod = await import('../../../src/main/ipc/handle');
  mod.setSenderPolicy({ devOrigin: null, rendererDir });
  mod.setWindowIds({ main: () => mainId, bar: () => barId, test: () => testId });
});

const invokeChannels = Object.keys(INVOKE_ARGS);
const sendChannels = Object.keys(SEND_ARGS);
const anyArgs = z.array(z.unknown());

/** Registers every channel in the table with a spy, accepting any arguments (the audience check is what is under test). */
function registerAll(): Map<string, ReturnType<typeof vi.fn>> {
  const spies = new Map<string, ReturnType<typeof vi.fn>>();
  for (const channel of Object.keys(CHANNEL_AUDIENCE)) {
    const spy = vi.fn();
    spies.set(channel, spy);
    if (sendChannels.includes(channel)) mod.handleSend(channel, anyArgs as never, spy as never);
    else mod.handle(channel, anyArgs as never, spy as never);
  }
  return spies;
}

/** Calls a channel from a sender. An invoke resolves to its outcome; a send returns nothing to look at. */
async function call(channel: string, senderEvent: unknown): Promise<'ok' | string> {
  if (sendChannels.includes(channel)) {
    h.send.get(channel)!(senderEvent);
    return 'ok';
  }
  return h.invoke.get(channel)!(senderEvent).then(
    () => 'ok',
    (e: Error) => e.message,
  );
}

describe('the table', () => {
  it('has exactly one audience for every invoke and send channel, and nothing else', () => {
    expect(Object.keys(CHANNEL_AUDIENCE).sort()).toEqual([...invokeChannels, ...sendChannels].sort());
    for (const audience of Object.values(CHANNEL_AUDIENCE))
      expect(['main', 'bar', 'either', 'test']).toContain(audience);
  });

  it('gives each named channel its intended audience', () => {
    const main = [
      'secrets:set',
      'secrets:status',
      'providers:list',
      'models:list',
      'provider:verify',
      'app:info',
      'meeting:disclosure',
      'meeting:agree',
      'meeting:audio-test',
    ];
    const mainPrefixed = [...invokeChannels].filter((c) => c.startsWith('project:') || c.startsWith('notes:'));
    expect(mainPrefixed.length).toBeGreaterThan(8);
    for (const c of [...main, ...mainPrefixed])
      expect(CHANNEL_AUDIENCE[c as keyof typeof CHANNEL_AUDIENCE], c).toBe('main');
    for (const c of [
      'window:show-main',
      'overlay:resize',
      'overlay:collapse',
      'overlay:ask-input',
      'meeting:start',
      'meeting:ask',
      'meeting:capture-failed',
      'meeting:set-source',
      'meeting:audio',
    ]) {
      expect(CHANNEL_AUDIENCE[c as keyof typeof CHANNEL_AUDIENCE], c).toBe('bar');
    }
    expect(CHANNEL_AUDIENCE['meeting:audio-test-report' as keyof typeof CHANNEL_AUDIENCE]).toBe('test');
    for (const c of [
      'settings:get',
      'settings:set',
      'meeting:stop',
      'meeting:status',
      'ask:start',
      'ask:cancel',
      'answer:copy',
      'reference:reveal',
    ]) {
      expect(CHANNEL_AUDIENCE[c as keyof typeof CHANNEL_AUDIENCE], c).toBe('either');
    }
  });

  it('refuses a channel that has no audience when it is registered', () => {
    expect(() => mod.handle('t:unlisted', anyArgs, () => 1)).toThrow(/audience/);
    expect(() => mod.handleSend('t:unlisted-send', anyArgs, () => undefined)).toThrow(/audience/);
  });
});

describe('a call from the right window reaches the handler, from the wrong one it does not', () => {
  it.each(Object.entries(CHANNEL_AUDIENCE))('%s (%s)', async (channel, audience) => {
    const spies = registerAll();
    const spy = spies.get(channel)!;
    const fromMain = event(10, 'app');
    const fromBar = event(20, 'overlay');
    const fromTest = event(30, 'audio-test');
    const by = { main: [fromMain], bar: [fromBar], test: [fromTest], either: [fromMain, fromBar] }[audience];
    const allowed = by;
    // The audio test's window may call only its own channel, and nobody else may call that one.
    const refused = [fromMain, fromBar, fromTest].filter((e) => !by.includes(e));
    for (const e of allowed) {
      spy.mockClear();
      expect(await call(channel, e)).toBe('ok');
      expect(spy).toHaveBeenCalledTimes(1);
    }
    for (const e of refused) {
      spy.mockClear();
      const result = await call(channel, e);
      expect(spy).not.toHaveBeenCalled();
      if (!sendChannels.includes(channel)) expect(result).toContain(REFUSED);
    }
    // A trusted page that is neither window is refused everywhere.
    spy.mockClear();
    const stranger = await call(channel, event(99, 'app'));
    expect(spy).not.toHaveBeenCalled();
    if (!sendChannels.includes(channel)) expect(stranger).toContain(REFUSED);
  });

  it('refuses before the arguments are parsed: a wrong window learns nothing about whether its arguments were valid', async () => {
    mod.handle(IPC.secretsSet, INVOKE_ARGS[IPC.secretsSet], vi.fn());
    const wrong = event(20, 'overlay');
    const valid = await h.invoke.get(IPC.secretsSet)!(wrong, 'anthropic', 'k').catch((e: Error) => e.message);
    const invalid = await h.invoke.get(IPC.secretsSet)!(wrong, 42).catch((e: Error) => e.message);
    expect(valid).toBe(invalid);
    expect(valid).toContain(REFUSED);
    expect(valid).not.toContain('invalid arguments');
  });

  it('a page that is not one of ours is still refused as before, whatever its window id', async () => {
    const spies = registerAll();
    const foreign = { sender: { id: 10 }, senderFrame: { url: 'https://evil.example/', parent: null } };
    await expect(h.invoke.get(IPC.settingsGet)!(foreign)).rejects.toThrow('sender not allowed');
    expect(spies.get(IPC.settingsGet)).not.toHaveBeenCalled();
  });
});

describe('a window that does not exist', () => {
  it('with no bar, every bar channel is refused and the handler is not called', async () => {
    const spies = registerAll();
    barId = null;
    for (const [channel, audience] of Object.entries(CHANNEL_AUDIENCE)) {
      if (audience !== 'bar') continue;
      // null must not equal null: a sender with no id at all does not match a missing bar either
      for (const e of [event(20, 'overlay'), event(10, 'app'), { ...event(1), sender: {} }]) {
        const result = await call(channel, e);
        if (!sendChannels.includes(channel)) expect(result, channel).toContain(REFUSED);
        expect(spies.get(channel), channel).not.toHaveBeenCalled();
      }
    }
  });

  it('with no main window, every main channel is refused', async () => {
    const spies = registerAll();
    mainId = null;
    for (const [channel, audience] of Object.entries(CHANNEL_AUDIENCE)) {
      if (audience !== 'main') continue;
      expect(await call(channel, event(10, 'app')), channel).toContain(REFUSED);
      expect(await call(channel, { ...event(1), sender: {} }), channel).toContain(REFUSED);
      expect(spies.get(channel)).not.toHaveBeenCalled();
    }
  });

  it('with no audio test window, its channel is refused to everyone, and a missing sender id matches nothing', async () => {
    const spies = registerAll();
    testId = null;
    for (const e of [event(30, 'audio-test'), event(10, 'app'), event(20, 'overlay'), { ...event(1), sender: {} }]) {
      expect(await call(IPC.audioTestReport, e)).toContain(REFUSED);
    }
    expect(spies.get(IPC.audioTestReport)).not.toHaveBeenCalled();
  });

  it('an either channel is refused when neither window exists', async () => {
    const spies = registerAll();
    mainId = null;
    barId = null;
    expect(await call(IPC.settingsGet, { ...event(1), sender: {} })).toContain(REFUSED);
    expect(spies.get(IPC.settingsGet)).not.toHaveBeenCalled();
  });

  it('a window getter that throws counts as no window', async () => {
    const spies = registerAll();
    mod.setWindowIds({
      main: () => {
        throw new Error('destroyed');
      },
      bar: () => 20,
    });
    expect(await call(IPC.secretsStatus, event(10, 'app'))).toContain(REFUSED);
    expect(spies.get(IPC.secretsStatus)).not.toHaveBeenCalled();
    expect(await call(IPC.meetingStart, event(20, 'overlay'))).toBe('ok');
  });

  it('reads the ids when the call arrives: a main window made again with a new id is accepted and the old id refused', async () => {
    const spies = registerAll();
    expect(await call(IPC.projectList, event(10, 'app'))).toBe('ok');
    mainId = 11;
    spies.get(IPC.projectList)!.mockClear();
    expect(await call(IPC.projectList, event(11, 'app'))).toBe('ok');
    expect(spies.get(IPC.projectList)).toHaveBeenCalledTimes(1);
    spies.get(IPC.projectList)!.mockClear();
    expect(await call(IPC.projectList, event(10, 'app'))).toContain(REFUSED);
    expect(spies.get(IPC.projectList)).not.toHaveBeenCalled();
  });

  it('a bar made again with a new id is seen as well', async () => {
    const spies = registerAll();
    barId = 21;
    expect(await call(IPC.meetingStart, event(21, 'overlay'))).toBe('ok');
    spies.get(IPC.meetingStart)!.mockClear();
    expect(await call(IPC.meetingStart, event(20, 'overlay'))).toContain(REFUSED);
    expect(spies.get(IPC.meetingStart)).not.toHaveBeenCalled();
  });
});

describe('a send that is refused is dropped and counted', () => {
  it('counts the drop by reason and never calls the handler', async () => {
    const spies = registerAll();
    const before = mod.droppedSendReasonCount(IPC.sendMeetingAudio, 'audience');
    h.send.get(IPC.sendMeetingAudio)!(event(10, 'app'));
    expect(spies.get(IPC.sendMeetingAudio)).not.toHaveBeenCalled();
    expect(mod.droppedSendReasonCount(IPC.sendMeetingAudio, 'audience')).toBe(before + 1);
  });
});

describe('a sender whose id cannot be read', () => {
  const throwing = () => ({
    sender: {
      get id(): number {
        throw new Error('Object has been destroyed');
      },
      isDestroyed: () => true,
      send: vi.fn(),
    },
    senderFrame: { url: page('app'), parent: null },
  });
  it.each<string>([IPC.secretsStatus, IPC.meetingStart, IPC.settingsGet])(
    'an invoke on %s is refused with the fixed sentence and the handler is not called',
    async (channel) => {
      const spies = registerAll();
      expect(await call(channel, throwing())).toContain(REFUSED);
      expect(spies.get(channel)).not.toHaveBeenCalled();
    },
  );
  // The table has one send channel (a bar one), so the main and either audiences are tried on channels added to it for this test only.
  it.each(['main', 'bar', 'either'] as const)(
    'a send on a %s channel is dropped and counted, and the handler is not called',
    async (audience) => {
      const channel = `t:${audience}-send`;
      const table = (await import('../../../src/shared/ipc-contract')).CHANNEL_AUDIENCE as Record<string, string>; // the instance handle.ts reads
      table[channel] = audience;
      try {
        const spy = vi.fn();
        mod.handleSend(channel, anyArgs as never, spy as never);
        const before = mod.droppedSendCount(channel);
        expect(() => h.send.get(channel)!(throwing())).not.toThrow();
        expect(spy).not.toHaveBeenCalled();
        expect(mod.droppedSendCount(channel)).toBe(before + 1);
      } finally {
        delete table[channel];
      }
    },
  );
});

describe('which settings schema a sender gets', () => {
  it('only the main window gets the full one, only the bar the small one, and anyone else nothing', async () => {
    const { applySettingsFrom } = await import('../../../src/main/ipc/settings');
    expect(await applySettingsFrom('main', { llm: { provider: 'ollama' } }, false)).toEqual(DEFAULT_SETTINGS);
    expect(await applySettingsFrom('bar', { overlay: { opacity: 0.5 } }, false)).toEqual(
      barSettingsView(DEFAULT_SETTINGS),
    );
    expect(h.patches).toHaveLength(2);
    h.patches.length = 0;
    expect(() => applySettingsFrom(null, { overlay: { opacity: 0.5 } }, false)).toThrow(REFUSED);
    expect(() => applySettingsFrom('bar', { llm: { provider: 'ollama' } }, false)).toThrow(REFUSED);
    expect(h.patches).toEqual([]);
  });

  it("during a meeting the main window may change only what can change mid-meeting: the bar's look and automatic answers", async () => {
    const { applySettingsFrom } = await import('../../../src/main/ipc/settings');
    const { MEETING_RUNNING } = await import('../../../src/main/services/project/consent-text');
    for (const patch of [
      { meeting: { autoAnswer: true } },
      { overlay: { opacity: 0.6 } },
      { overlay: { fontSize: 15 }, meeting: { autoAnswer: false } },
    ]) {
      await applySettingsFrom('main', patch, true);
    }
    expect(h.patches).toHaveLength(3);
    h.patches.length = 0;
    const refused: unknown[] = [
      { llm: { provider: 'ollama' } },
      { llm: { model: 'x' } },
      { stt: { provider: 'deepgram' } },
      { meeting: { microphone: true } },
      { meeting: { hideFromScreenShare: true } },
      { meeting: { micDevice: null } },
      { appearance: { theme: 'light' } },
      { hotkeys: { askNow: 'F9' } },
      { overlay: { opacity: 0.6 }, llm: { provider: 'ollama' } }, // one allowed key does not carry a refused one
    ];
    for (const patch of refused)
      expect(() => applySettingsFrom('main', patch as never, true), JSON.stringify(patch)).toThrow(MEETING_RUNNING);
    expect(h.patches).toEqual([]);
    // The bar's own rules do not change with a meeting.
    await applySettingsFrom('bar', { meeting: { autoAnswer: true } }, true);
    expect(() => applySettingsFrom('bar', { meeting: { microphone: true } }, true)).toThrow(REFUSED);
  });
});

describe('settings:set as registered', () => {
  it('asks whether a meeting is active at each call: refused from the main window while it is, written once it is not', async () => {
    let active = true;
    const { registerSettingsIpc } = await import('../../../src/main/ipc/settings');
    const { MEETING_RUNNING } = await import('../../../src/main/services/project/consent-text');
    registerSettingsIpc(() => active);
    const set = (patch: unknown) =>
      h.invoke.get(IPC.settingsSet)!(event(10), patch).then(
        () => 'ok',
        (err: Error) => err.message,
      );
    expect(await set({ llm: { provider: 'ollama' } })).toBe(MEETING_RUNNING);
    expect(await set({ meeting: { autoAnswer: true } })).toBe('ok');
    active = false;
    expect(await set({ llm: { provider: 'ollama' } })).toBe('ok');
    expect(h.patches).toEqual([{ meeting: { autoAnswer: true } }, { llm: { provider: 'ollama' } }]);
  });
});

describe('secrets:set', () => {
  it('is refused while a meeting runs, and stores nothing; it works again once the meeting has ended', async () => {
    let inMeeting = true;
    const { registerSecretsIpc } = await import('../../../src/main/ipc/secrets');
    const { MEETING_RUNNING } = await import('../../../src/main/services/project/consent-text');
    registerSecretsIpc(() => inMeeting);
    const set = () =>
      h.invoke.get(IPC.secretsSet)!(event(10), 'anthropic', 'k').then(
        () => 'ok',
        (err: Error) => err.message,
      );
    expect(await set()).toBe(MEETING_RUNNING);
    expect(h.patches).toEqual([]);
    inMeeting = false;
    expect(await set()).toBe('ok');
    expect(h.patches).toEqual([{ secret: 'anthropic' }]);
  });
});

describe('settings:set from the bar', () => {
  beforeEach(async () => {
    const { registerSettingsIpc } = await import('../../../src/main/ipc/settings');
    registerSettingsIpc(() => false);
  });
  const set = (e: unknown, patch: unknown) =>
    h.invoke.get(IPC.settingsSet)!(e, patch).then(
      () => 'ok',
      (err: Error) => err.message,
    );

  it('writes each of the three settings the bar changes', async () => {
    for (const patch of [
      { meeting: { autoAnswer: true } },
      { overlay: { opacity: 0.5 } },
      { overlay: { fontSize: 14 } },
      { overlay: { opacity: 0.9, fontSize: 12 }, meeting: { autoAnswer: false } },
    ]) {
      expect(await set(event(20, 'overlay'), patch)).toBe('ok');
    }
    expect(h.patches).toHaveLength(4);
    expect(h.patches[0]).toEqual({ meeting: { autoAnswer: true } });
  });

  it('refuses any other key, whole, with nothing written', async () => {
    const bad: unknown[] = [
      { llm: { provider: 'ollama' } },
      { llm: { endpoints: { ollama: { baseURL: 'http://127.0.0.1:11434' } } } },
      { setupDone: true },
      { hotkeys: { askNow: 'Ctrl+Shift+A' } },
      { meeting: { microphone: true } },
      { meeting: { autoAnswer: true, microphone: true } },
      { meeting: { micDevice: { id: 'a', label: 'Desk mic' } } },
      { meeting: { micDevice: null } },
      { meeting: { autoAnswer: true, micDevice: { id: 'a', label: 'Desk mic' } } },
      { overlay: { opacity: 0.5 }, setupDone: true },
      { overlay: { opacity: 0.5 }, llm: { provider: 'ollama' } },
      { appearance: { theme: 'light' } },
      { stt: { provider: 'fake' } },
      { transcript: { windowChars: 1000 } },
    ];
    for (const patch of bad) expect(await set(event(20, 'overlay'), patch), JSON.stringify(patch)).toContain(REFUSED);
    expect(h.patches).toEqual([]);
  });

  it('still refuses a value the full schema refuses, from the bar', async () => {
    expect(await set(event(20, 'overlay'), { overlay: { opacity: 5 } })).not.toBe('ok');
    expect(h.patches).toEqual([]);
  });

  it('leaves the main window with the full patch schema', async () => {
    for (const patch of [
      { llm: { provider: 'ollama' } },
      { setupDone: true },
      { appearance: { theme: 'light' } },
      { meeting: { microphone: true } },
      { hotkeys: { askNow: 'Ctrl+Alt+A' } },
      { meeting: { micDevice: { id: 'a', label: 'Desk mic' } } },
    ]) {
      expect(await set(event(10, 'app'), patch)).toBe('ok');
    }
    expect(h.patches).toHaveLength(6);
  });

  it('refuses a stranger window and still refuses the bar when it does not exist', async () => {
    expect(await set(event(99, 'app'), { overlay: { opacity: 0.5 } })).toContain(REFUSED);
    barId = null;
    expect(await set(event(20, 'overlay'), { overlay: { opacity: 0.5 } })).toContain(REFUSED);
    expect(h.patches).toEqual([]);
  });
});
