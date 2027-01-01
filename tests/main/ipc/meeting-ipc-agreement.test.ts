import { goneForGood } from '../../helpers/meeting-service';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { AgreementStore } from '../../../src/main/services/meeting/meeting-agreement';
import type { MeetingService } from '../../../src/main/services/meeting/meeting';
import { IPC } from '../../../src/shared/ipc-contract';
import { MEETING_HOOKS } from '../../helpers/meeting-fakes';
import { MSG_NOT_STARTED, MSG_SPEECH_DISCONNECTED } from '../../../src/main/services/meeting/meeting-agreement';
import { PREPARE_FIRST } from '../../../src/main/services/project/consent-text';
import { MSG_AGREE_RUNNING, MSG_SETTINGS_CHANGED, MSG_SETTINGS_SAVING } from '../../../src/shared/constants';
import { NOT_FROM_THIS_WINDOW } from '../../../src/main/ipc/handle';

const h = vi.hoisted(() => ({
  on: new Map<string, (e: unknown, ...a: unknown[]) => void>(),
  handle: new Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>>(),
}));

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '', getVersion: () => '0', getAppPath: () => '' },
  ipcMain: {
    on: (c: string, f: (e: unknown, ...a: unknown[]) => void) => void h.on.set(c, f),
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

describe('the agreement to listen and the ends of a meeting (main window, bar, note)', () => {
  const MAIN = 1;
  const BAR = 2;
  const rendererDir = join(tmpdir(), 'howdunnit-app', 'out', 'renderer');
  const page = (name: string) => pathToFileURL(join(rendererDir, name, 'index.html')).href;
  const event = (senderId: number, url = page('app')) => ({
    sender: { id: senderId, isDestroyed: () => false, send: vi.fn() },
    senderFrame: { url, parent: null },
  });
  const fromMain = () => event(MAIN, page('app'));
  const fromBar = () => event(BAR, page('overlay'));
  const refused = /this code: meeting:/;
  const NOT_STARTED = MSG_NOT_STARTED;
  const DISCONNECTED = MSG_SPEECH_DISCONNECTED;
  const UNREACHABLE = 'Could not reach the speech service. Check your Deepgram key and connection.';

  type Live = {
    microphone: boolean;
    autoAnswer: boolean;
    hideFromScreenShare: boolean;
    sttProviderId: string;
    sttName: string;
    providerName: string;
    answersHost: string | null;
    answersHere: boolean;
    warmsCache: boolean;
    destination: string;
    hasKey: boolean;
    blocked?: string | null;
  };
  let bar: number | null;
  let live: Live;
  let store: AgreementStore;
  let mainEvents: [string, unknown][];
  let createBar: Mock<(opts: { hideFromScreenShare: boolean }) => void>;
  let closeBar: Mock<() => void>;
  let meeting: MeetingService;
  let sttHandlers: { onClose(r: 'closed' | 'error'): void } | null;
  let openFails: boolean;
  let duringOpen: (() => void) | null;
  /** The projects main knows: a name for one that has been read, null for one that has not. Anything else is unknown. */
  let known: Record<string, string | null>;
  let active: string | null;
  let setActive: Mock<(id: string) => void>;

  beforeEach(async () => {
    vi.resetModules();
    h.on.clear();
    h.handle.clear();
    known = { p1: 'Alpha', p2: 'Beta', unread: null, nopages: 'Gamma' };
    active = 'p1';
    setActive = vi.fn((id: string) => {
      active = id;
    });
    bar = null;
    live = {
      microphone: true,
      autoAnswer: true,
      hideFromScreenShare: false,
      sttProviderId: 'deepgram',
      sttName: 'Deepgram',
      providerName: 'Anthropic (Claude)',
      answersHost: null,
      answersHere: false,
      warmsCache: true,
      destination: 'anthropic|model',
      hasKey: true,
    };
    mainEvents = [];
    sttHandlers = null;
    openFails = false;
    duringOpen = null;
    createBar = vi.fn(() => {
      bar = BAR;
    });
    closeBar = vi.fn(() => {
      bar = null;
    });
    const handleMod = await import('../../../src/main/ipc/handle');
    handleMod.setSenderPolicy({ devOrigin: null, rendererDir });
    handleMod.setWindowIds({ main: () => MAIN, bar: () => bar });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const agreementMod = await import('../../../src/main/services/meeting/meeting-agreement');
    store = agreementMod.createAgreementStore();
    const mod = await import('../../../src/main/ipc/meeting');
    const wiring = await import('../../../src/main/services/meeting/meeting-wiring');
    const { MeetingService: Service } = await import('../../../src/main/services/meeting/meeting');
    const provider = {
      id: 'p',
      displayName: 'p',
      needsApiKey: true,
      verify: vi.fn(),
      open: async (hs: { onClose(r: 'closed' | 'error'): void }) => {
        duringOpen?.();
        if (openFails) throw new Error('no');
        sttHandlers ??= hs;
        return { sendAudio: () => true, close: () => undefined };
      },
    };
    meeting = new Service({
      ...MEETING_HOOKS,
      overlayId: () => bar,
      sttProvider: () => provider as never,
      sttName: () => 'Deepgram',
      hasKey: () => live.hasKey,
      takeAgreement: () => store.take(),
      activeProject: () => active,
      onEnd: wiring.meetingEndHook({ closeBar, sendToMain: (c, p) => void mainEvents.push([c, p]) }),
      captureSource: () => 'loopback',
      windowChars: () => 4000,
      emitState: () => undefined,
      emitTranscript: () => undefined,
      setPassive: () => undefined,
      setMeetingActive: () => undefined,
      now: () => 0,
      recordLatency: () => undefined,
    });
    mod.registerMeetingIpc(meeting, () => bar, {
      live: () => live,
      project: (id) => (known[id] != null ? { name: known[id] } : null),
      activeId: () => active,
      setActive,
      restoreActive: (id) => {
        active = id;
      },
      usable: (id) => id !== 'nopages', // a project that was read but has no project notes yet
      agreements: store,
      createBar,
      closeBar,
    });
  });

  const READ_FIRST = PREPARE_FIRST;
  const invoke = (channel: string, e: unknown, ...args: unknown[]) => h.handle.get(channel)!(e, ...args);
  const fingerprint = async (id = 'p1') =>
    ((await invoke(IPC.meetingDisclosure, fromMain(), id)) as { fingerprint: string }).fingerprint;
  const agree = async (id = 'p1') => invoke(IPC.meetingAgree, fromMain(), id, await fingerprint(id));

  it('the disclosure and the agreement are refused from the bar, from another page of ours and from a foreign frame', async () => {
    const fp = await fingerprint();
    bar = BAR; // with a bar present, so the bar is refused for being the wrong window and not for being absent
    for (const e of [fromBar(), event(3, page('app')), event(MAIN, 'https://evil.example/')]) {
      await expect(invoke(IPC.meetingDisclosure, e, 'p1')).rejects.toThrow();
      await expect(invoke(IPC.meetingAgree, e, 'p1', fp)).rejects.toThrow();
    }
    expect(createBar).not.toHaveBeenCalled();
    expect(setActive).not.toHaveBeenCalled();
    expect(store.take()).toBeNull();
  });

  it('refuses arguments that are not a project id and a fingerprint, extra arguments and no arguments', async () => {
    const fp = '0123456789abcdef';
    for (const args of [
      [],
      ['x'],
      [fp],
      ['p1'],
      ['p1', 'x'],
      ['p1', '0123456789ABCDEF'],
      ['p1', '0123456789abcde'],
      ['p1', '0123456789abcdef0'],
      ['p1', 1],
      [1, fp],
      ['../x', fp],
      ['p 1', fp],
      ['x'.repeat(65), fp],
      ['p1', { fingerprint: fp }],
      ['p1', fp, 'extra'],
    ]) {
      await expect(invoke(IPC.meetingAgree, fromMain(), ...args), JSON.stringify(args)).rejects.toThrow(
        'invalid arguments',
      );
    }
    for (const args of [[], [1], ['../x'], ['x'.repeat(65)], ['p1', 'extra']]) {
      await expect(invoke(IPC.meetingDisclosure, fromMain(), ...args), JSON.stringify(args)).rejects.toThrow(
        'invalid arguments',
      );
    }
    bar = BAR; // the bar exists, so only its arguments are in question
    await expect(invoke(IPC.meetingCaptureFailed, fromBar(), 'extra')).rejects.toThrow('invalid arguments');
    expect(createBar).not.toHaveBeenCalled();
    expect(setActive).not.toHaveBeenCalled();
    expect(store.take()).toBeNull();
  });

  it('an unknown project, an unread project and a project with no notes are refused with the prepare-first sentence', async () => {
    const fp = await fingerprint();
    for (const id of ['nope', 'unread', 'nopages']) {
      await expect(invoke(IPC.meetingDisclosure, fromMain(), id)).rejects.toThrow(READ_FIRST);
      await expect(invoke(IPC.meetingAgree, fromMain(), id, fp)).rejects.toThrow(READ_FIRST);
    }
    expect(createBar).not.toHaveBeenCalled();
    expect(setActive).not.toHaveBeenCalled();
    expect(active).toBe('p1');
    expect(store.take()).toBeNull();
  });

  it('is refused while a settings or key write is still in progress, and accepted once it has finished', async () => {
    const writes = await import('../../../src/main/services/config/config-writes');
    let finish: () => void = () => undefined;
    const write = writes.trackConfigWrite(new Promise<void>((r) => (finish = r)));
    const fp = await fingerprint();
    await expect(invoke(IPC.meetingAgree, fromMain(), 'p1', fp)).rejects.toThrow(MSG_SETTINGS_SAVING);
    expect(createBar).not.toHaveBeenCalled();
    expect(setActive).not.toHaveBeenCalled();
    expect(store.take()).toBeNull();
    finish();
    await write;
    await invoke(IPC.meetingAgree, fromMain(), 'p1', fp);
    expect(createBar).toHaveBeenCalledTimes(1);
  });

  it('a write that changed what the screen showed is caught once it has finished: the fingerprint no longer matches', async () => {
    const writes = await import('../../../src/main/services/config/config-writes');
    let finish: () => void = () => undefined;
    const fp = await fingerprint();
    const write = writes.trackConfigWrite(
      new Promise<void>((r) => (finish = r)).then(() => {
        live = { ...live, destination: 'ollama|http://elsewhere.test' };
      }),
    );
    await expect(invoke(IPC.meetingAgree, fromMain(), 'p1', fp)).rejects.toThrow(MSG_SETTINGS_SAVING);
    finish();
    await write;
    await expect(invoke(IPC.meetingAgree, fromMain(), 'p1', fp)).rejects.toThrow(MSG_SETTINGS_CHANGED);
    expect(createBar).not.toHaveBeenCalled();
  });

  it('the fingerprint of the words shown for one project is refused for another, and nothing changes', async () => {
    const fpOne = await fingerprint('p1');
    expect(await fingerprint('p2')).not.toBe(fpOne);
    await expect(invoke(IPC.meetingAgree, fromMain(), 'p2', fpOne)).rejects.toThrow(MSG_SETTINGS_CHANGED);
    expect(createBar).not.toHaveBeenCalled();
    expect(setActive).not.toHaveBeenCalled();
    expect(active).toBe('p1');
    expect(store.take()).toBeNull();
  });

  it('an agreement, even a refused one, and a start from the bar end the audio test and destroy its window', async () => {
    const { audioTest, configureAudioTest } = await import('../../../src/main/windows/audio-test');
    let up = false;
    configureAudioTest({
      mainId: () => MAIN,
      meetingBusy: () => false,
      now: () => 0,
      open: () => ((up = true), 30),
      destroy: () => void (up = false),
      notify: () => undefined,
    });
    audioTest().start(MAIN, { microphone: true, micDeviceId: null });
    expect(up).toBe(true);
    await expect(invoke(IPC.meetingAgree, fromMain(), 'p1', '0123456789abcdef')).rejects.toThrow(); // a wrong fingerprint is refused
    expect(up).toBe(false);
    audioTest().start(MAIN, { microphone: true, micDeviceId: null });
    await agree('p1');
    expect(up).toBe(false);
    audioTest().start(MAIN, { microphone: true, micDeviceId: null });
    await invoke(IPC.meetingStart, fromBar()).catch(() => undefined);
    expect(up).toBe(false);
  });

  it('a good agree for another project makes it the active one first, then stores a note that holds it and creates one bar', async () => {
    const order: string[] = [];
    setActive.mockImplementation((id) => {
      active = id;
      order.push(`active:${id}`);
    });
    createBar.mockImplementation(() => {
      order.push(`bar:${store.take() === null ? 'no-note' : 'note'}`);
      bar = BAR;
    });
    await agree('p2');
    expect(active).toBe('p2');
    expect(order).toEqual(['active:p2', 'bar:note']);
    expect(createBar).toHaveBeenCalledOnce();
  });

  it('when the active project cannot be set no note is stored and no bar is created', async () => {
    const fp = await fingerprint('p2');
    setActive.mockImplementation(() => {
      throw new Error('Unknown project.');
    });
    await expect(invoke(IPC.meetingAgree, fromMain(), 'p2', fp)).rejects.toThrow();
    expect(createBar).not.toHaveBeenCalled();
    expect(store.take()).toBeNull();
    expect(active).toBe('p1');
  });

  it('a start whose active project is no longer the one agreed is not started, and nothing is opened', async () => {
    await agree('p2');
    active = 'p1'; // the active project changed between the agreement and the start
    await expect(invoke(IPC.meetingStart, fromBar())).rejects.toThrow(NOT_STARTED);
    expect(meeting.status()).toEqual({ state: 'error', message: NOT_STARTED });
    expect(mainEvents).toEqual([[IPC.evMeetingEnded, { message: NOT_STARTED }]]);
    expect(closeBar).toHaveBeenCalledOnce();
  });

  it('the disclosure is written by main from the settings as they are now, and names the project main holds', async () => {
    type Map = { label: string; text: string }[];
    const d = (await invoke(IPC.meetingDisclosure, fromMain(), 'p1')) as {
      map: Map;
      microphone: boolean;
      autoAnswer: boolean;
      hideFromScreenShare: boolean;
      needsKey: boolean;
      projectName: string;
    };
    expect(d).toMatchObject({
      microphone: true,
      autoAnswer: true,
      hideFromScreenShare: false,
      needsKey: false,
      projectName: 'Alpha',
    });
    expect(((await invoke(IPC.meetingDisclosure, fromMain(), 'p2')) as { projectName: string }).projectName).toBe(
      'Beta',
    );
    expect(d.map.map((r) => r.label)).toEqual(['To Deepgram', 'To Anthropic (Claude)', 'Kept by Howdunnit']);
    expect(d.map[0]!.text).toMatch(/your microphone/);
    live = { ...live, microphone: false, autoAnswer: false, hideFromScreenShare: true, hasKey: false };
    const e = (await invoke(IPC.meetingDisclosure, fromMain(), 'p1')) as {
      map: Map;
      needsKey: boolean;
      hideFromScreenShare: boolean;
    };
    expect(e.needsKey).toBe(true);
    expect(e.hideFromScreenShare).toBe(true);
    expect(e.map[0]!.text).toMatch(
      /^Your PC audio, to turn speech into text\. Your microphone too, if you turn it on\.$/,
    );
    expect(e.map).toHaveLength(3);
  });

  it('agree is refused while a meeting runs, with its sentence, and stores no note and creates no bar', async () => {
    await agree();
    expect(await meeting.start(BAR)).toMatchObject({ ok: true });
    createBar.mockClear();
    await expect(agree()).rejects.toThrow(MSG_AGREE_RUNNING);
    expect(createBar).not.toHaveBeenCalled();
    expect(store.take()).toBeNull();
  });

  it('agree is refused while a bar exists that has not started its meeting yet', async () => {
    await agree();
    createBar.mockClear();
    await expect(agree()).rejects.toThrow(MSG_AGREE_RUNNING);
    expect(createBar).not.toHaveBeenCalled();
  });

  it('agree is refused with no key stored, with its sentence, and stores no note and creates no bar', async () => {
    const fp = await fingerprint();
    live = { ...live, hasKey: false };
    await expect(invoke(IPC.meetingAgree, fromMain(), 'p1', fp)).rejects.toThrow('Add a Deepgram key first.');
    expect(createBar).not.toHaveBeenCalled();
    expect(setActive).not.toHaveBeenCalled();
    expect(store.take()).toBeNull();
  });

  it('with no usable answers provider, the disclosure and a refused agree carry one sentence and change nothing', async () => {
    expect(((await invoke(IPC.meetingDisclosure, fromMain(), 'p1')) as { blocked: string | null }).blocked).toBeNull();
    const fp = await fingerprint('p2');
    live = { ...live, blocked: 'Add an API key for Anthropic (Claude) first.' };
    expect(((await invoke(IPC.meetingDisclosure, fromMain(), 'p2')) as { blocked: string | null }).blocked).toBe(
      'Add an API key for Anthropic (Claude) first.',
    );
    await expect(invoke(IPC.meetingAgree, fromMain(), 'p2', fp)).rejects.toThrow(
      'Add an API key for Anthropic (Claude) first.',
    );
    live = { ...live, blocked: 'Choose a model for Ollama first.' };
    await expect(invoke(IPC.meetingAgree, fromMain(), 'p2', fp)).rejects.toThrow('Choose a model for Ollama first.');
    expect(createBar).not.toHaveBeenCalled();
    expect(setActive).not.toHaveBeenCalled();
    expect(active).toBe('p1');
    expect(store.take()).toBeNull();
  });

  it('agree is refused with a stale fingerprint, for each thing it covers, and stores no note and creates no bar', async () => {
    const changes: Partial<Live>[] = [
      { microphone: false },
      { autoAnswer: false },
      { hideFromScreenShare: true },
      { sttProviderId: 'other' },
      { destination: 'gemini|model' },
      { destination: 'anthropic|model-2' },
      { destination: 'anthropic|http://elsewhere|model' },
    ];
    for (const change of changes) {
      const fp = await fingerprint();
      const before = { ...live };
      live = { ...live, ...change };
      await expect(invoke(IPC.meetingAgree, fromMain(), 'p1', fp)).rejects.toThrow(MSG_SETTINGS_CHANGED);
      live = before;
    }
    expect(createBar).not.toHaveBeenCalled();
    expect(setActive).not.toHaveBeenCalled();
    expect(store.take()).toBeNull();
  });

  it('a good agree stores one note, made from the settings in main, and creates one bar', async () => {
    await agree();
    expect(createBar).toHaveBeenCalledOnce();
    expect(store.take()).toEqual({
      projectId: 'p1',
      microphone: true,
      autoAnswer: true,
      hideFromScreenShare: false,
      destination: 'anthropic|model',
    });
    expect(store.take()).toBeNull();
  });

  it('the bar is made with the screen-share choice that was agreed (T12): off by default, on when the switch was on', async () => {
    await agree();
    expect(createBar).toHaveBeenLastCalledWith({ hideFromScreenShare: false });
    store.clear();
    bar = null;
    createBar.mockClear();
    live = { ...live, hideFromScreenShare: true };
    await agree();
    expect(createBar).toHaveBeenLastCalledWith({ hideFromScreenShare: true });
    expect(store.take()).toMatchObject({ hideFromScreenShare: true });
  });

  it('the meeting the bar starts takes its microphone from the note, while automatic answers follow the setting live', async () => {
    await agree();
    live = { ...live, microphone: false, autoAnswer: false };
    expect(await invoke(IPC.meetingStart, fromBar())).toMatchObject({ microphone: true });
    expect(meeting.status()).toMatchObject({ state: 'listening', microphone: true });
  });

  it('a start that did not follow an agreement ends with the not-started reason, closes the bar and tells the main window', async () => {
    bar = BAR; // a bar exists, but nothing was agreed
    await expect(invoke(IPC.meetingStart, fromBar())).rejects.toThrow(NOT_STARTED);
    expect(closeBar).toHaveBeenCalledOnce();
    expect(mainEvents).toEqual([[IPC.evMeetingEnded, { message: NOT_STARTED }]]);
  });

  it('a note is used once: a second start from the bar finds none', async () => {
    await agree();
    await invoke(IPC.meetingStart, fromBar());
    await invoke(IPC.meetingStop, fromBar());
    bar = BAR;
    await expect(invoke(IPC.meetingStart, fromBar())).rejects.toThrow(NOT_STARTED);
  });

  it('meeting:capture-failed is refused from the main window and leaves the meeting running', async () => {
    await agree();
    await invoke(IPC.meetingStart, fromBar());
    await expect(invoke(IPC.meetingCaptureFailed, fromMain())).rejects.toThrow(NOT_FROM_THIS_WINDOW);
    await expect(invoke(IPC.meetingCaptureFailed, event(BAR, 'https://evil.example/'))).rejects.toThrow(
      'sender not allowed',
    );
    expect(meeting.status().state).toBe('listening');
    expect(closeBar).not.toHaveBeenCalled();
    expect(mainEvents).toEqual([]);
  });

  it('meeting:capture-failed keeps the meeting running with PC audio unavailable, main window told nothing', async () => {
    await agree();
    await invoke(IPC.meetingStart, fromBar());
    await invoke(IPC.meetingCaptureFailed, fromBar());
    expect(meeting.status()).toMatchObject({ state: 'listening', pcUnavailable: true, pcOn: true });
    expect(mainEvents).toEqual([]);
    expect(closeBar).not.toHaveBeenCalled();
  });

  it('meeting:set-source from the bar switches a source for the running meeting, the microphone too although it started off', async () => {
    live.microphone = false;
    await agree();
    await invoke(IPC.meetingStart, fromBar());
    expect(meeting.status()).toMatchObject({ micOn: false, pcOn: true });
    await invoke(IPC.meetingSetSource, fromBar(), { source: 'pc', on: false });
    expect(meeting.status()).toMatchObject({ pcOn: false });
    await invoke(IPC.meetingSetSource, fromBar(), { source: 'mic', on: true }); // a live switch: it opens now
    expect(meeting.status()).toMatchObject({ micOn: true });
    await invoke(IPC.meetingSetSource, fromBar(), { source: 'mic', on: false });
    expect(meeting.status()).toMatchObject({ micOn: false });
    await invoke(IPC.meetingSetSource, fromBar(), { source: 'pc', on: true });
    expect(meeting.status()).toMatchObject({ pcOn: true });
    expect(meeting.status().state).toBe('listening');
    expect(mainEvents).toEqual([]);
  });

  it('meeting:set-source refuses the main window, a foreign frame and bad arguments, and changes nothing', async () => {
    await agree();
    await invoke(IPC.meetingStart, fromBar());
    await expect(invoke(IPC.meetingSetSource, fromMain(), { source: 'pc', on: false })).rejects.toThrow(
      NOT_FROM_THIS_WINDOW,
    );
    await expect(
      invoke(IPC.meetingSetSource, event(BAR, 'https://evil.example/'), { source: 'pc', on: false }),
    ).rejects.toThrow('sender not allowed');
    const bad: unknown[][] = [
      [],
      ['pc'],
      [{ source: 'pc' }],
      [{ on: false }],
      [{ source: 'speaker', on: false }],
      [{ source: 'pc', on: 'no' }],
      [{ source: 'pc', on: 0 }],
      [{ source: 'pc', on: false, extra: 1 }],
      [{ source: 'pc', on: false }, 'extra'],
      [null],
      ['pc', false],
      [{ source: ['pc'], on: false }],
    ];
    for (const args of bad)
      await expect(invoke(IPC.meetingSetSource, fromBar(), ...args), JSON.stringify(args)).rejects.toThrow(
        'invalid arguments',
      );
    expect(meeting.status()).toMatchObject({ state: 'listening', pcOn: true, micOn: true });
  });

  it('meeting:set-source with no meeting running does nothing', async () => {
    bar = BAR;
    await invoke(IPC.meetingSetSource, fromBar(), { source: 'pc', on: false });
    expect(meeting.status()).toEqual({ state: 'idle' });
    expect(mainEvents).toEqual([]);
    expect(closeBar).not.toHaveBeenCalled();
  });

  it('End from the user tells the main window of the end, with no message, and closes the bar', async () => {
    await agree();
    await invoke(IPC.meetingStart, fromBar());
    await invoke(IPC.meetingStop, fromBar());
    expect(meeting.status()).toEqual({ state: 'idle' });
    expect(mainEvents).toEqual([[IPC.evMeetingEnded, { message: null }]]);
    expect(closeBar).toHaveBeenCalledOnce();
    // Stop from the main window is the same.
    mainEvents.length = 0;
    await agree();
    await invoke(IPC.meetingStart, fromBar());
    await invoke(IPC.meetingStop, fromMain());
    expect(mainEvents).toEqual([[IPC.evMeetingEnded, { message: null }]]);
    expect(closeBar).toHaveBeenCalledTimes(2);
  });

  it('End pressed on a bar whose meeting has not started closes the bar, and tells the main window nothing', async () => {
    await agree();
    expect(meeting.status()).toEqual({ state: 'idle' });
    await invoke(IPC.meetingStop, fromBar());
    expect(closeBar).toHaveBeenCalledOnce();
    expect(bar).toBeNull();
    expect(mainEvents).toEqual([]);
  });

  it('End pressed on a new bar while the state is still the error of the meeting before closes the bar', async () => {
    await agree();
    await invoke(IPC.meetingStart, fromBar());
    goneForGood(sttHandlers); // the speech service goes away: the meeting ends with a reason
    expect(meeting.status().state).toBe('error');
    closeBar.mockClear();
    mainEvents.length = 0;
    await agree(); // the next bar; the service still says error
    expect(meeting.status().state).toBe('error');
    await invoke(IPC.meetingStop, fromBar());
    expect(closeBar).toHaveBeenCalledOnce();
    expect(meeting.status().state).toBe('error'); // stop itself stays a no-op on error
    expect(mainEvents).toEqual([]);
  });

  it('a stop from the main window closes no bar that has not started', async () => {
    await agree();
    await invoke(IPC.meetingStop, fromMain());
    expect(closeBar).not.toHaveBeenCalled();
  });

  it('every other end closes the bar once and tells the main window its reason', async () => {
    // the speech service drops
    await agree();
    await invoke(IPC.meetingStart, fromBar());
    goneForGood(sttHandlers);
    expect(mainEvents).toEqual([[IPC.evMeetingEnded, { message: DISCONNECTED }]]);
    expect(closeBar).toHaveBeenCalledTimes(1);
    // the speech service cannot be reached
    mainEvents.length = 0;
    openFails = true;
    await agree();
    await expect(invoke(IPC.meetingStart, fromBar())).rejects.toThrow(UNREACHABLE);
    expect(mainEvents).toEqual([[IPC.evMeetingEnded, { message: UNREACHABLE }]]);
    expect(closeBar).toHaveBeenCalledTimes(2);
    // the key was removed between the agreement and the start
    mainEvents.length = 0;
    openFails = false;
    await agree();
    live = { ...live, hasKey: false };
    await expect(invoke(IPC.meetingStart, fromBar())).rejects.toThrow('Add a Deepgram key first.');
    expect(mainEvents).toEqual([[IPC.evMeetingEnded, { message: 'Add a Deepgram key first.' }]]);
    expect(closeBar).toHaveBeenCalledTimes(3);
  });

  it('the bar going away (crash, blocked navigation, close) ends the meeting through stop, with no message', async () => {
    await agree();
    await invoke(IPC.meetingStart, fromBar());
    meeting.stop(); // what onOverlayGone does
    expect(closeBar).toHaveBeenCalledOnce();
    expect(mainEvents).toEqual([[IPC.evMeetingEnded, { message: null }]]);
    meeting.stop(); // a second stop of an idle meeting does nothing more
    expect(closeBar).toHaveBeenCalledOnce();
  });

  it('a start abandoned because the bar changed under it tells the main window why and closes the bar', async () => {
    await agree();
    duringOpen = () => {
      bar = 99; // another bar replaced this one while the speech sessions opened
    };
    await expect(invoke(IPC.meetingStart, fromBar())).rejects.toThrow('The overlay window changed. Start again.');
    expect(mainEvents).toEqual([[IPC.evMeetingEnded, { message: NOT_STARTED }]]);
    expect(closeBar).toHaveBeenCalledOnce();
  });

  it('a stop pressed by the user in the middle of a start gives the main window no message', async () => {
    await agree();
    duringOpen = () => meeting.stop();
    await expect(invoke(IPC.meetingStart, fromBar())).rejects.toThrow();
    expect(mainEvents).toEqual([[IPC.evMeetingEnded, { message: null }]]);
    expect(closeBar).toHaveBeenCalledOnce();
  });

  it('two starts at once from the bar cannot both take the note: one starts, the other is refused', async () => {
    await agree();
    const results = await Promise.allSettled([
      invoke(IPC.meetingStart, fromBar()),
      invoke(IPC.meetingStart, fromBar()),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(String(lost.reason)).toContain(MSG_AGREE_RUNNING);
    expect(meeting.status().state).toBe('listening');
    expect(store.take()).toBeNull();
    expect(mainEvents).toEqual([]);
  });

  it('meeting:capture-failed from the bar when no meeting is running does nothing', async () => {
    bar = BAR;
    await invoke(IPC.meetingCaptureFailed, fromBar());
    expect(meeting.status()).toEqual({ state: 'idle' });
    expect(mainEvents).toEqual([]);
    expect(closeBar).not.toHaveBeenCalled();
  });

  it('the disclosure and the agreement are refused from a sub-frame of the main window', async () => {
    const fp = await fingerprint();
    const sub = {
      sender: { id: MAIN, isDestroyed: () => false, send: vi.fn() },
      senderFrame: { url: page('app'), parent: {} },
    };
    await expect(invoke(IPC.meetingDisclosure, sub, 'p1')).rejects.toThrow();
    await expect(invoke(IPC.meetingAgree, sub, 'p1', fp)).rejects.toThrow();
    expect(createBar).not.toHaveBeenCalled();
    expect(store.take()).toBeNull();
  });

  it('a failure to tell the main window still closes the bar', async () => {
    const { meetingEndHook } = await import('../../../src/main/services/meeting/meeting-wiring');
    const close = vi.fn();
    const hook = meetingEndHook({
      closeBar: close,
      sendToMain: () => {
        throw new Error('window gone');
      },
    });
    expect(() => hook({ message: 'x' })).toThrow();
    expect(close).toHaveBeenCalledOnce();
  });

  it('createBar failing leaves no note and the agree fails', async () => {
    createBar.mockImplementationOnce(() => {
      throw new Error('no window');
    });
    await expect(agree()).rejects.toThrow(refused);
    expect(store.take()).toBeNull();
  });

  it('createBar failing after the active project changed restores the earlier active project, no note, no bar', async () => {
    createBar.mockImplementationOnce(() => {
      throw new Error('no window');
    });
    await expect(agree('p2')).rejects.toThrow(refused);
    expect(setActive).toHaveBeenCalledExactlyOnceWith('p2');
    expect(store.take()).toBeNull();
    expect(bar).toBeNull();
    expect(active).toBe('p1');
  });

  it('createBar failing when no project was active before puts that back too', async () => {
    active = null;
    createBar.mockImplementationOnce(() => {
      throw new Error('no window');
    });
    await expect(agree('p2')).rejects.toThrow(refused);
    expect(store.take()).toBeNull();
    expect(active).toBeNull();
  });
});
