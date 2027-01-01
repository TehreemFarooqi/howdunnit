import { goneForGood } from '../../../helpers/meeting-service';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { AUDIO_FORMAT, AUDIO_FRAME_BYTES } from '../../../../src/shared/audio';
import { IPC } from '../../../../src/shared/ipc-contract';
import { fakeMeetingApi } from '../../../helpers/meeting-fakes';
import { MSG_NOT_STARTED, MSG_SPEECH_DISCONNECTED } from '../../../../src/main/services/meeting/meeting-agreement';
import { NOT_FROM_THIS_WINDOW } from '../../../../src/main/ipc/handle';
import { PREPARE_FIRST } from '../../../../src/main/services/project/consent-text';
import { MEETING_ENDED } from '../../../../src/main/services/meeting/meeting-ask';
import { MSG_NOTHING_HEARD } from '../../../../src/main/services/meeting/meeting-types';
import { computerWord } from '../../../../src/shared/platform';

type Fn = Mock<(...a: unknown[]) => unknown>;

const savedHost = {
  platform: Object.getOwnPropertyDescriptor(process, 'platform'),
  arch: Object.getOwnPropertyDescriptor(process, 'arch'),
  getSystemVersion: Object.getOwnPropertyDescriptor(process, 'getSystemVersion'),
};

function asHost(platform: string, arch: string, version: string): void {
  const proc = process as NodeJS.Process & { getSystemVersion?: () => string };
  Object.defineProperty(proc, 'platform', { configurable: true, value: platform });
  Object.defineProperty(proc, 'arch', { configurable: true, value: arch });
  Object.defineProperty(proc, 'getSystemVersion', { configurable: true, value: () => version });
}

function restoreHost(): void {
  const proc = process as NodeJS.Process & { getSystemVersion?: () => string };
  if (savedHost.platform) Object.defineProperty(proc, 'platform', savedHost.platform);
  if (savedHost.arch) Object.defineProperty(proc, 'arch', savedHost.arch);
  if (savedHost.getSystemVersion) Object.defineProperty(proc, 'getSystemVersion', savedHost.getSystemVersion);
  else Reflect.deleteProperty(proc, 'getSystemVersion');
}
const h = vi.hoisted(() => ({
  on: new Map<string, (e: unknown, ...a: unknown[]) => void>(),
  handle: new Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>>(),
  packaged: false,
  overlaySend: null as unknown as Fn,
  otherSend: null as unknown as Fn,
  mainSend: null as unknown as Fn,
  openBar: null as unknown as Fn,
  closeBar: null as unknown as Fn,
  order: [] as string[],
  providerIds: [] as string[],
  onTurn: null as null | ((t: { kind: 'end'; turnIndex: number; text: string }) => void),
  onClose: null as null | ((reason: 'closed' | 'error') => void),
  win: null as unknown,
  other: null as unknown,
  main: null as unknown,
  barWindow: null as unknown,
  activeProjectId: 'p-one' as string | null,
  llmProvider: 'anthropic',
  llmModel: 'test-model',
  microphone: true,
  autoAnswer: true,
  needsKey: false,
  opens: 0,
  ask: null as unknown as Fn,
  cancel: null as unknown as Fn,
  /** The question call (askQuestionCall): the written-out question is never produced here, so every call is a skip. */
  detect: vi.fn(async (..._a: unknown[]) => ({ ok: true, result: { kind: 'skip' } })),
  search: vi.fn((..._a: unknown[]) => [] as unknown[]),
  warm: vi.fn((..._a: unknown[]) => undefined),
  warmLookup: vi.fn((..._a: unknown[]) => Promise.resolve()),
  endLookup: vi.fn(),
  questionVector: vi.fn(async (_question: string) => new Float32Array([1])),
  /** The answer cache's warm-up at meeting start (warmAnswerCache). */
  warmCache: vi.fn((..._a: unknown[]) => undefined),
  /** Every way Electron can put a dialog in front of the user: a meeting start opens none. */
  dialog: { showMessageBox: vi.fn(), showMessageBoxSync: vi.fn(), showOpenDialog: vi.fn(), showErrorBox: vi.fn() },
}));

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return h.packaged;
    },
    getPath: () => '',
    getVersion: () => '0',
    getAppPath: () => '',
  },
  ipcMain: {
    on: (c: string, f: (e: unknown, ...a: unknown[]) => void) => void h.on.set(c, f),
    handle: (c: string, f: (e: unknown, ...a: unknown[]) => Promise<unknown>) => void h.handle.set(c, f),
  },
  BrowserWindow: class {
    static getAllWindows(): unknown[] {
      return [h.win, h.other];
    }
  },
  dialog: h.dialog,
  shell: {},
  clipboard: {},
  safeStorage: {},
}));
// The answers provider is always usable here; the notes service, its wiring and the answer cache are not what this file tests.
vi.mock('../../../../src/main/services/notes/notes', () => ({
  NotesService: class {
    llmGap() {
      return null;
    }
    usable() {
      return true;
    }
  },
}));
vi.mock('../../../../src/main/services/notes/notes-wiring', () => ({ realNotesDeps: () => ({}) }));
vi.mock('../../../../src/main/services/meeting/cache-warm', () => ({
  warmAnswerCache: (...a: unknown[]) => h.warmCache(...a),
}));
vi.mock('../../../../src/main/services/meeting/cache-warm-default', () => ({ defaultWarmDeps: () => ({}) }));
vi.mock('../../../../src/main/windows/overlay', () => ({
  getOverlay: () => h.win,
  setOverlayAskInput: vi.fn(),
  setOverlayListening: (...a: unknown[]) => h.order.push(`passive:${String(a[0])}`),
  setOverlayMeetingActive: vi.fn(),
}));
vi.mock('../../../../src/main/windows/main-window', () => ({
  getMainWindow: () => h.main,
  mainWindowId: () => MAIN,
  showMainWindow: vi.fn(),
  hideMainWindow: () => h.order.push('hide-main'),
}));
vi.mock('../../../../src/main/windows/open-overlay', () => ({
  createBar: (...a: unknown[]) => h.openBar(...a),
  closeBar: (...a: unknown[]) => h.closeBar(...a),
}));
vi.mock('../../../../src/main/services/config/settings', () => ({
  settings: () => ({
    get: () => ({
      stt: { provider: 'deepgram' },
      llm: {
        provider: h.llmProvider,
        model: h.llmModel,
        endpoints: { ollama: { baseURL: 'http://localhost:11434' }, openaiCompatible: { baseURL: '' } },
      },
      meeting: { autoAnswer: h.autoAnswer, microphone: h.microphone },
      transcript: { windowChars: 2000 },
      activeProjectId: h.activeProjectId,
    }),
  }),
}));
vi.mock('../../../../src/main/services/project/projects', () => ({
  // p-one and p-two have been read; p-unread has not.
  readProject: (id: string) => (id === 'p-one' || id === 'p-two' ? { id, name: id === 'p-one' ? 'One' : 'Two' } : null),
  setActiveProject: (id: string) => {
    h.activeProjectId = id;
  },
  indexPathFor: (id: string) => `/indexes/${id}.db`,
}));
vi.mock('../../../../src/main/services/lookup/lookups', () => ({
  lookups: {
    warm: (...a: unknown[]) => h.warmLookup(...a),
    endMeeting: () => h.endLookup(),
    questionVector: (question: string) => h.questionVector(question),
  },
}));
vi.mock('../../../../src/main/services/config/secrets', () => ({ getSecret: () => null }));
vi.mock('../../../../src/main/services/stt/registry', () => ({
  getSttProvider: (id: string) => {
    h.providerIds.push(id);
    return {
      id,
      name: 'Deepgram',
      needsApiKey: h.needsKey,
      open: async (handlers: { onTurn: typeof h.onTurn; onClose: typeof h.onClose }) => {
        h.opens += 1;
        h.onTurn = handlers.onTurn;
        if (h.opens === 1) h.onClose = handlers.onClose; // the first open is the PC audio's stream
        return { sendAudio: () => true, close: () => undefined };
      },
    };
  },
}));
vi.mock('../../../../src/main/services/ask/answer-runner', () => ({
  cancelAnswer: (...a: unknown[]) => h.cancel(...a),
}));
vi.mock('../../../../src/main/services/meeting/question-call', () => ({
  askQuestionCall: (...a: unknown[]) => h.detect(...a),
  defaultQuestionCallDeps: () => ({}),
}));
vi.mock('../../../../src/main/services/meeting/conversation-search', () => ({
  topicSearchForProject: (...a: unknown[]) => h.search(...a),
  callContextForProject: (id: string) => ({ projectName: id }),
}));
vi.mock('../../../../src/main/services/notes/semantic', () => ({
  warmSemantic: (...a: unknown[]) => h.warm(...a),
  embedderWhenLoaded: () => null,
  loadedEmbedder: () => null,
}));
vi.mock('../../../../src/main/services/ask/ask', () => ({
  askQuestion: (...a: unknown[]) => h.ask(...a),
  SEMANTIC_ASK_MS: 150,
}));

const OVERLAY = 7;
const MAIN = 3;
const rendererDir = join(tmpdir(), 'howdunnit-app', 'out', 'renderer');
const overlayPage = pathToFileURL(join(rendererDir, 'overlay', 'index.html')).href;
const appPage = pathToFileURL(join(rendererDir, 'app', 'index.html')).href;
const event = () => ({
  sender: { id: OVERLAY, isDestroyed: () => false, send: vi.fn() },
  senderFrame: { url: overlayPage, parent: null },
});
const mainEvent = () => ({
  sender: { id: MAIN, isDestroyed: () => false, send: vi.fn() },
  senderFrame: { url: appPage, parent: null },
});

async function load() {
  vi.resetModules();
  h.on.clear();
  h.handle.clear();
  h.providerIds = [];
  h.order.length = 0;
  h.onTurn = null;
  h.onClose = null;
  h.opens = 0;
  h.overlaySend = vi.fn();
  h.otherSend = vi.fn();
  h.mainSend = vi.fn();
  // The bar exists only between the agreement and the end of the meeting, as in the real app.
  h.openBar = vi.fn(() => {
    h.win = h.barWindow;
  });
  h.closeBar = vi.fn(() => {
    h.win = null;
  });
  h.ask = vi.fn(async () => undefined);
  h.cancel = vi.fn();
  h.barWindow = { isDestroyed: () => false, webContents: { id: OVERLAY, send: h.overlaySend } };
  h.win = null;
  h.other = { isDestroyed: () => false, webContents: { id: 99, send: h.otherSend } };
  h.main = { isDestroyed: () => false, webContents: { id: MAIN, send: h.mainSend } };
  const handleMod = await import('../../../../src/main/ipc/handle');
  handleMod.setSenderPolicy({ devOrigin: null, rendererDir });
  handleMod.setWindowIds({ main: () => MAIN, bar: () => (h.win ? OVERLAY : null) });
  return {
    ...(await import('../../../../src/main/ipc/meeting')),
    ...(await import('../../../../src/main/services/registry')),
  };
}

/** The route every meeting takes now: the main window reads the words, sends their fingerprint back, then the bar starts the meeting. */
async function agree(projectId = 'p-one'): Promise<void> {
  const d = (await h.handle.get(IPC.meetingDisclosure)!(mainEvent(), projectId)) as { fingerprint: string };
  await h.handle.get(IPC.meetingAgree)!(mainEvent(), projectId, d.fingerprint);
}

describe('the real meeting wiring (getMeeting)', () => {
  afterEach(() => {
    h.microphone = true;
    h.autoAnswer = true;
    h.needsKey = false;
    h.llmProvider = 'anthropic';
    h.llmModel = 'test-model';
  });

  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv('HOWDUNNIT_E2E', '');
    h.packaged = false;
  });

  it('a meeting tells a repeat with the vector the local model makes of the question', async () => {
    await load();
    const { realMeetingDeps } = await import('../../../../src/main/services/meeting/meeting-wiring');
    const { runDeps, noCounts } = await import('../../../../src/main/services/meeting/meeting-run');
    const shared = {
      meeting: () => ({ activeTopic: () => ({ ids: [] as string[], titles: [] as string[] }) }),
      notes: () => ({ llmGap: () => null, meetingEnded: () => {} }),
    };
    const vector = await runDeps(realMeetingDeps(shared), null, noCounts()).questionVector?.(
      'q?',
      new AbortController().signal,
    );
    expect(vector).toEqual(new Float32Array([1]));
    expect(h.questionVector).toHaveBeenCalledExactlyOnceWith('q?');
  });

  it('says an answer is being written while one is', async () => {
    await load();
    const { realMeetingDeps } = await import('../../../../src/main/services/meeting/meeting-wiring');
    const { askTracker } = await import('../../../../src/main/services/ask/ask-tracker');
    const shared = {
      meeting: () => ({ activeTopic: () => ({ ids: [] as string[], titles: [] as string[] }) }),
      notes: () => ({ llmGap: () => null, meetingEnded: () => {} }),
    };
    const deps = realMeetingDeps(shared);
    expect(deps.answering?.()).toBe(false);
    const token = askTracker.begin({ isDestroyed: () => false, send: () => {} }, 'x');
    expect(deps.answering?.()).toBe(true);
    askTracker.end(token);
    expect(deps.answering?.()).toBe(false);
  });

  it('the notes are told when a meeting has ended', async () => {
    await load();
    const { realMeetingDeps } = await import('../../../../src/main/services/meeting/meeting-wiring');
    const meetingEnded = vi.fn();
    const shared = {
      meeting: () => ({ activeTopic: () => ({ ids: [] as string[], titles: [] as string[] }) }),
      notes: () => ({ llmGap: () => null, meetingEnded }),
    };
    realMeetingDeps(shared).onEnded();
    expect(meetingEnded).toHaveBeenCalledOnce();
  });

  it('realMeetingDeps.autoAnswer follows the live setting across platforms and capture sources', async () => {
    await load();
    const { realMeetingDeps } = await import('../../../../src/main/services/meeting/meeting-wiring');
    const shared = {
      meeting: () => ({ activeTopic: () => ({ ids: [] as string[], titles: [] as string[] }) }),
      notes: () => ({ llmGap: () => null, meetingEnded: () => {} }),
    };
    const answer = (source?: 'synthetic' | 'loopback' | 'silent') => {
      const fn = realMeetingDeps(shared, source === undefined ? {} : { captureSource: source }).autoAnswer;
      expect(fn).toEqual(expect.any(Function));
      return fn!();
    };
    for (const [platform, arch, version] of [
      ['win32', 'x64', '10.0.22631'],
      ['darwin', 'arm64', '15.1.1'],
      ['linux', 'x64', '6.8.0'],
    ] as const) {
      asHost(platform, arch, version);
      try {
        h.autoAnswer = true;
        expect(answer(), platform).toBe(true);
        expect(answer('loopback'), platform).toBe(true);
        expect(answer('synthetic'), platform).toBe(true);
        h.autoAnswer = false;
        expect(answer(), platform).toBe(false);
        expect(answer('loopback'), platform).toBe(false);
      } finally {
        restoreHost();
      }
    }
  });

  it('opens no dialog: a meeting start that is refused shows the user none', async () => {
    const { getMeeting, registerMeetingIpc } = await load();
    registerMeetingIpc();
    h.win = h.barWindow; // a bar exists, but nothing was agreed
    await expect(getMeeting().start(OVERLAY)).resolves.toMatchObject({ ok: false });
    expect(h.closeBar).toHaveBeenCalledOnce(); // the start ran to its refusal, so the absence of a dialog is not a start that never ran
    for (const [name, method] of Object.entries(h.dialog)) expect(method, name).not.toHaveBeenCalled();
  });

  it('a start with no agreement does not open the speech service, closes the bar and tells the main window', async () => {
    const { getMeeting } = await load();
    h.win = h.barWindow; // a bar exists, but nothing was agreed
    await expect(getMeeting().start(OVERLAY)).resolves.toEqual({ ok: false, message: MSG_NOT_STARTED });
    expect(h.opens).toBe(0);
    expect(h.closeBar).toHaveBeenCalledOnce();
    expect(h.mainSend).toHaveBeenCalledExactlyOnceWith(IPC.evMeetingEnded, { message: MSG_NOT_STARTED });
    expect(h.overlaySend.mock.calls.map((c) => c[0])).not.toContain(IPC.evMeetingEnded);
  });

  it('the agreement creates the bar, the bar then starts the meeting, and the meeting follows the note', async () => {
    const { getMeeting, registerMeetingIpc } = await load();
    registerMeetingIpc();
    await agree();
    expect(h.openBar).toHaveBeenCalledOnce();
    asHost('win32', 'x64', '10.0.22631');
    try {
      await expect(getMeeting().start(OVERLAY)).resolves.toMatchObject({
        ok: true,
        source: 'loopback',
        microphone: true,
      });
    } finally {
      restoreHost();
    }
    expect(getMeeting().status()).toMatchObject({ state: 'listening', microphone: true, autoAnswer: true });
    expect(h.opens).toBe(2);
    expect([...new Set(h.providerIds)]).toEqual(['deepgram']);
    expect(h.closeBar).not.toHaveBeenCalled();
    expect(h.mainSend).not.toHaveBeenCalled();
  });

  it('the main window is hidden when the meeting is listening, not before, and before the bar is made passive', async () => {
    const { getMeeting, registerMeetingIpc } = await load();
    registerMeetingIpc();
    await agree();
    expect(h.order).toEqual([]); // the agreement and the bar being made hide nothing
    const started = getMeeting().start(OVERLAY);
    expect(h.order).toEqual([]); // starting hides nothing
    await started;
    expect(h.order).toEqual(['hide-main', 'passive:true']);
  });

  it('a start that fails leaves the main window on screen', async () => {
    const { getMeeting, registerMeetingIpc } = await load();
    registerMeetingIpc();
    h.win = h.barWindow; // a bar with no agreement behind it
    await getMeeting().start(OVERLAY);
    expect(h.order).not.toContain('hide-main');
  });

  it('opens one speech session when the microphone was off at the agreement; a later setting changes nothing', async () => {
    h.microphone = false;
    const { getMeeting, registerMeetingIpc } = await load();
    registerMeetingIpc();
    await agree();
    h.microphone = true; // changed after the agreement
    await getMeeting().start(OVERLAY);
    expect(h.opens).toBe(1);
    expect(getMeeting().status().microphone).toBe(false);
  });

  it('the agreement names the one answers provider, and automatic answers hold only while its model stays the agreed one', async () => {
    h.llmProvider = 'ollama';
    const { getMeeting, registerMeetingIpc } = await load();
    registerMeetingIpc();
    const d = (await h.handle.get(IPC.meetingDisclosure)!(mainEvent(), 'p-one')) as { map: { label: string }[] };
    const here = `on this ${computerWord(process.platform)}`;
    expect(d.map.map((r) => r.label)).toEqual(['To Deepgram', `To Ollama ${here}`, 'Kept by Howdunnit']);
    await agree();
    await getMeeting().start(OVERLAY);
    expect(getMeeting().autoDestinationHolds()).toBe(true);
    h.llmModel = 'another-model';
    expect(getMeeting().autoDestinationHolds()).toBe(false);
  });

  it('automatic answers stop holding when the answers provider changes after the agreement', async () => {
    const { getMeeting, registerMeetingIpc } = await load();
    registerMeetingIpc();
    await agree();
    await getMeeting().start(OVERLAY);
    expect(getMeeting().autoDestinationHolds()).toBe(true);
    h.llmProvider = 'gemini';
    expect(getMeeting().autoDestinationHolds()).toBe(false);
  });

  it('with the test build installed, a meeting needs the agreement, then uses the fake speech service', async () => {
    const { configureServices, getMeeting, registerMeetingIpc } = await load();
    const { install } = await import('../../../e2e/app/install');
    configureServices(
      install({
        env: { HOWDUNNIT_E2E: '1' },
        registerLlmProvider: vi.fn(),
        registerSttProvider: vi.fn(),
        appendSwitch: vi.fn(),
      }),
    );
    registerMeetingIpc();
    h.win = h.barWindow;
    await expect(getMeeting().start(OVERLAY)).resolves.toMatchObject({ ok: false });
    h.win = null;
    await agree();
    await expect(getMeeting().start(OVERLAY)).resolves.toMatchObject({ ok: true, source: 'synthetic' });
    expect([...new Set(h.providerIds)]).toEqual(['fake-stt']);
    expect(getMeeting().status().autoAnswer).toBe(true); // the note says what the settings said, as in a packaged build
  });

  it('without the test build installed, a meeting uses the real speech provider and audio, same agreement', async () => {
    const { getMeeting, registerMeetingIpc } = await load();
    registerMeetingIpc();
    h.win = h.barWindow;
    await expect(getMeeting().start(OVERLAY)).resolves.toMatchObject({ ok: false });
    h.win = null;
    await agree();
    asHost('win32', 'x64', '10.0.22631');
    try {
      await expect(getMeeting().start(OVERLAY)).resolves.toMatchObject({ ok: true, source: 'loopback' });
    } finally {
      restoreHost();
    }
    expect([...new Set(h.providerIds)]).toEqual(['deepgram']);
  });

  it('refuses overrides that come after the meeting service is built, so a test build never half-applies', async () => {
    const { configureServices, getMeeting } = await load();
    getMeeting();
    expect(() => configureServices({ captureSource: 'silent' })).toThrow('configure them before first use');
  });

  it('with no key stored the screen is told so and the agreement is refused, with no bar made', async () => {
    h.needsKey = true;
    const { registerMeetingIpc } = await load();
    registerMeetingIpc();
    const d = (await h.handle.get(IPC.meetingDisclosure)!(mainEvent(), 'p-one')) as {
      needsKey: boolean;
      fingerprint: string;
    };
    expect(d.needsKey).toBe(true);
    await expect(h.handle.get(IPC.meetingAgree)!(mainEvent(), 'p-one', d.fingerprint)).rejects.toThrow(
      'Add a Deepgram key first.',
    );
    expect(h.openBar).not.toHaveBeenCalled();
  });

  it('the agreement and the words come from the main window only, not from the bar', async () => {
    const { registerMeetingIpc } = await load();
    registerMeetingIpc();
    await expect(h.handle.get(IPC.meetingDisclosure)!(event(), 'p-one')).rejects.toThrow(NOT_FROM_THIS_WINDOW);
    await expect(h.handle.get(IPC.meetingAgree)!(event(), 'p-one', '0123456789abcdef')).rejects.toThrow(
      NOT_FROM_THIS_WINDOW,
    );
    expect(h.openBar).not.toHaveBeenCalled();
  });

  it('the agreement makes the named project the active one, and a start finds the meeting about it', async () => {
    h.activeProjectId = 'p-one';
    const { getMeeting, registerMeetingIpc } = await load();
    registerMeetingIpc();
    await agree('p-two');
    expect(h.activeProjectId).toBe('p-two');
    await expect(getMeeting().start(OVERLAY)).resolves.toMatchObject({ ok: true });
  });

  it('a project that has not been read is refused for the words and the agreement, and the active project stays', async () => {
    h.activeProjectId = 'p-one';
    const { registerMeetingIpc } = await load();
    registerMeetingIpc();
    await expect(h.handle.get(IPC.meetingDisclosure)!(mainEvent(), 'p-unread')).rejects.toThrow(PREPARE_FIRST);
    await expect(h.handle.get(IPC.meetingAgree)!(mainEvent(), 'p-unread', '0123456789abcdef')).rejects.toThrow(
      PREPARE_FIRST,
    );
    expect(h.activeProjectId).toBe('p-one');
    expect(h.openBar).not.toHaveBeenCalled();
  });

  it("a meeting keeps its agreement's project when the active project changes mid-meeting", async () => {
    h.activeProjectId = 'p-one';
    h.microphone = false; // one speech session, so the turn handler is the other side's
    h.detect.mockClear();
    h.search.mockClear();
    h.warm.mockClear();
    h.warmLookup.mockClear();
    h.endLookup.mockClear();
    h.warmCache.mockClear();
    const { getMeeting, registerMeetingIpc } = await load();
    registerMeetingIpc();
    await agree('p-two');
    await getMeeting().start(OVERLAY);
    expect(getMeeting().projectId()).toBe('p-two');
    expect(h.warm).toHaveBeenCalledExactlyOnceWith('p-two');
    expect(h.warmLookup).toHaveBeenCalledExactlyOnceWith('/indexes/p-two.db', 'meeting');
    expect(h.warmCache).toHaveBeenCalledExactlyOnceWith('p-two', expect.any(AbortSignal), {});
    // project:set-active is accepted from either page: the real setter moves the active project to another one.
    const { setActiveProject } = await import('../../../../src/main/services/project/projects');
    setActiveProject('p-three');
    expect(h.activeProjectId).toBe('p-three');
    h.onTurn!({ kind: 'end', turnIndex: 0, text: 'where is the queue' });
    // The question call for the finished turn is told the meeting's project, never the active one.
    await Promise.resolve();
    expect(h.detect).toHaveBeenCalledTimes(1);
    expect(h.detect.mock.calls[0][1]).toMatchObject({
      projectName: 'p-two',
      kind: 'turn',
      before: [],
      turn: 'where is the queue',
    });
    expect(h.search).toHaveBeenCalledExactlyOnceWith('p-two', 'where is the queue');
    await h.handle.get(IPC.meetingAsk)!(event(), 5).catch(() => undefined);
    expect(h.ask).toHaveBeenCalledTimes(1);
    expect(h.ask.mock.calls[0][0]).toMatchObject({ projectId: 'p-two', question: 'where is the queue' });
    // The Answer key made its own call, which is told not to skip; the mock skipped, so the turn as heard was the question.
    expect(h.detect).toHaveBeenCalledTimes(2);
    expect(h.detect.mock.calls[1][1]).toMatchObject({ projectName: 'p-two', kind: 'answer-key' });
    expect(h.endLookup).not.toHaveBeenCalled();
    getMeeting().stop();
    expect(getMeeting().projectId()).toBeNull();
    expect(h.endLookup).toHaveBeenCalledTimes(1);
  });

  it('a detected question tells the bar with no payload: the question text stays in the main process', async () => {
    h.microphone = false;
    h.autoAnswer = true;
    h.detect.mockResolvedValueOnce({
      ok: true,
      result: { kind: 'question', text: 'How does the worker back off between retries?' },
    } as never);
    const { getMeeting, registerMeetingIpc } = await load();
    registerMeetingIpc();
    await agree('p-one');
    await getMeeting().start(OVERLAY);
    h.overlaySend.mockClear();
    h.onTurn!({ kind: 'end', turnIndex: 0, text: 'how does the worker back off between retries' });
    await vi.waitFor(() => expect(h.overlaySend.mock.calls.filter((c) => c[0] === IPC.evAutoAnswer)).toHaveLength(1));
    expect(h.overlaySend.mock.calls.find((c) => c[0] === IPC.evAutoAnswer)).toEqual([IPC.evAutoAnswer, undefined]);
    getMeeting().stop();
  });

  it('a start after the active project moved away from the agreed one is not started and opens nothing', async () => {
    const { getMeeting, registerMeetingIpc } = await load();
    registerMeetingIpc();
    await agree('p-two');
    h.activeProjectId = 'p-one'; // something else made another project active before the bar started
    await expect(getMeeting().start(OVERLAY)).resolves.toEqual({ ok: false, message: MSG_NOT_STARTED });
    expect(h.opens).toBe(0);
    expect(h.closeBar).toHaveBeenCalledOnce();
  });

  it('sends state and transcript events to the bar only, and a reason for an end to the main window only', async () => {
    const { getMeeting, registerMeetingIpc } = await load();
    registerMeetingIpc();
    await agree();
    await getMeeting().start(OVERLAY);
    h.onTurn!({ kind: 'end', turnIndex: 0, text: 'where is the queue' });
    const channels = h.overlaySend.mock.calls.map((c) => c[0]);
    expect(channels).toContain(IPC.evMeetingState);
    expect(channels).toContain(IPC.evMeetingTranscript);
    expect(h.otherSend).not.toHaveBeenCalled();
    expect(h.mainSend).not.toHaveBeenCalled();
    goneForGood({ onClose: h.onClose! }); // the speech service goes away: the one end with a reason
    expect(h.mainSend).toHaveBeenCalledExactlyOnceWith(IPC.evMeetingEnded, { message: MSG_SPEECH_DISCONNECTED });
    expect(h.closeBar).toHaveBeenCalledOnce();
    expect(h.otherSend).not.toHaveBeenCalled();
    expect(h.overlaySend.mock.calls.map((c) => c[0])).not.toContain(IPC.evMeetingEnded);
  });

  it('the bar going away before its page starts the meeting clears the note: a bar made later cannot use it', async () => {
    const { getMeeting, registerMeetingIpc, overlayGone } = await load();
    registerMeetingIpc();
    await agree();
    h.win = null; // the bar died before it called start
    overlayGone();
    h.win = h.barWindow; // a new bar within the 30 seconds
    await expect(getMeeting().start(OVERLAY)).resolves.toEqual({ ok: false, message: MSG_NOT_STARTED });
    expect(h.opens).toBe(0);
  });

  it('a meeting that started and ended leaves no note: a later start with no new agreement is not started', async () => {
    const { getMeeting, registerMeetingIpc } = await load();
    registerMeetingIpc();
    await agree();
    await getMeeting().start(OVERLAY);
    getMeeting().stop();
    h.win = h.barWindow;
    await expect(getMeeting().start(OVERLAY)).resolves.toMatchObject({ ok: false, message: MSG_NOT_STARTED });
  });

  it('an end with a reason is ended once: the bar going away afterwards does not end it again', async () => {
    const { registerMeetingIpc, overlayGone } = await load();
    registerMeetingIpc();
    await agree();
    const { getMeeting } = await import('../../../../src/main/services/registry');
    await getMeeting().start(OVERLAY);
    goneForGood({ onClose: h.onClose! });
    expect(h.mainSend).toHaveBeenCalledOnce();
    expect(h.closeBar).toHaveBeenCalledOnce();
    overlayGone(); // the closed bar reports that it is gone
    expect(h.mainSend).toHaveBeenCalledOnce();
    expect(h.closeBar).toHaveBeenCalledOnce();
    expect(getMeeting().status()).toEqual({ state: 'error', message: MSG_SPEECH_DISCONNECTED });
  });

  it('the bar watch: a bar whose page never called start has not started, and the main window is told', async () => {
    const { registerMeetingIpc, barWatch } = await load();
    registerMeetingIpc();
    await agree();
    const started = barWatch.mark();
    expect(started()).toBe(false);
    barWatch.onNeverStarted();
    expect(h.mainSend).toHaveBeenCalledExactlyOnceWith(IPC.evMeetingEnded, { message: MSG_NOT_STARTED });
    expect(h.overlaySend.mock.calls.map((c) => c[0])).not.toContain(IPC.evMeetingEnded);
  });

  it("the bar watch: once the bar's page has called start, that bar has started, even if the start failed", async () => {
    const { registerMeetingIpc, barWatch } = await load();
    registerMeetingIpc();
    h.win = h.barWindow;
    const started = barWatch.mark();
    await h.handle.get(IPC.meetingStart)!(event()).catch(() => undefined); // no agreement: the start fails and ends in error
    expect(started()).toBe(true);
    expect(barWatch.mark()()).toBe(false); // a bar made after it has not started yet, whatever the state left behind
  });

  it('the bar watch: a meeting that is listening has started', async () => {
    const { getMeeting, registerMeetingIpc, barWatch } = await load();
    registerMeetingIpc();
    await agree();
    const started = barWatch.mark();
    await getMeeting().start(OVERLAY); // not through the handler: the state alone says it
    expect(started()).toBe(true);
  });

  it('End by the user closes the bar and tells the main window, with no message', async () => {
    const { getMeeting, registerMeetingIpc } = await load();
    registerMeetingIpc();
    await agree();
    await getMeeting().start(OVERLAY);
    getMeeting().stop();
    expect(h.closeBar).toHaveBeenCalledOnce();
    expect(h.mainSend).toHaveBeenCalledExactlyOnceWith(IPC.evMeetingEnded, { message: null });
  });
});

describe('the success paths of the meeting handlers', () => {
  async function registered() {
    const mod = await load();
    const meeting = {
      ...fakeMeetingApi(),
      start: vi.fn(),
      stop: vi.fn(),
      status: vi.fn(() => ({ state: 'listening' as const })),
      acceptAudio: vi.fn(() => true),
      askInput: vi.fn(() => ({ query: 'where is claimJobs', heard: ['where is claimJobs'] })),
      beginAsk: vi.fn(() => ({ firstToken: vi.fn() })),
      captureFailed: vi.fn(),
      setSource: vi.fn(),
    };
    (await import('../../../../src/main/ipc/handle')).setWindowIds({ main: () => MAIN, bar: () => OVERLAY });
    mod.registerMeetingIpc(meeting as never, () => OVERLAY);
    return meeting;
  }

  it('overlay:ask-input hands the flag to the overlay window code', async () => {
    await registered();
    const { setOverlayAskInput } = await import('../../../../src/main/windows/overlay');
    await h.handle.get(IPC.overlayAskInput)!(event(), true);
    expect(setOverlayAskInput).toHaveBeenLastCalledWith(true);
    await h.handle.get(IPC.overlayAskInput)!(event(), false);
    expect(setOverlayAskInput).toHaveBeenLastCalledWith(false);
  });

  it('meeting:ask answers for the project that is active now', async () => {
    await registered();
    h.activeProjectId = 'p-two';
    await h.handle.get(IPC.meetingAsk)!(event(), 5).catch(() => undefined);
    expect(h.ask).toHaveBeenCalledTimes(1);
    expect(h.ask.mock.calls[0][0]).toMatchObject({ projectId: 'p-two', question: 'where is claimJobs' });
    h.activeProjectId = 'p-three';
    await h.handle.get(IPC.meetingAsk)!(event(), 6).catch(() => undefined);
    expect(h.ask.mock.calls[1][0]).toMatchObject({ projectId: 'p-three' });
  });

  it('meeting:capture-failed from the bar reaches the service', async () => {
    const meeting = await registered();
    await h.handle.get(IPC.meetingCaptureFailed)!(event());
    expect(meeting.captureFailed).toHaveBeenCalledOnce();
  });

  it('meeting:set-source from the bar reaches the service with the sender and both fields', async () => {
    const meeting = await registered();
    await h.handle.get(IPC.meetingSetSource)!(event(), { source: 'mic', on: false });
    expect(meeting.setSource).toHaveBeenCalledExactlyOnceWith(OVERLAY, 'mic', false);
  });

  it('audio frames from the overlay reach the service', async () => {
    const meeting = await registered();
    h.on.get(IPC.sendMeetingAudio)!(event(), AUDIO_FORMAT, new ArrayBuffer(AUDIO_FRAME_BYTES), 'others');
    expect(meeting.acceptAudio).toHaveBeenCalledTimes(1);
  });
});

describe('a meeting ending ends its answer (A1, production wiring)', () => {
  const ENDED = MEETING_ENDED;
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv('HOWDUNNIT_E2E', '');
    h.packaged = false;
  });

  /** A model call that never ends by itself; cancelling the answer ends it quietly, as the real runner does. */
  function hangingAsk(): void {
    h.ask = vi.fn(() => new Promise<void>((resolve) => (h.cancel = vi.fn(() => resolve()))));
  }

  it('Stop cancels the running meeting answer once, tells the window why, and leaves a typed answer alone', async () => {
    const { getMeeting, registerMeetingIpc } = await load();
    const { askTracker } = await import('../../../../src/main/services/ask/ask-tracker');
    registerMeetingIpc();
    const ev = event();
    await agree();
    await getMeeting().start(OVERLAY);
    h.onTurn!({ kind: 'end', turnIndex: 0, text: 'where is the queue' });
    hangingAsk();
    const first = h.handle.get(IPC.meetingAsk)!(ev, 1);
    await new Promise((r) => setTimeout(r, 0));
    expect(h.ask).toHaveBeenCalledTimes(1);
    const cancels = h.cancel;
    getMeeting().stop();
    expect(cancels).toHaveBeenCalledTimes(1);
    await expect(first).resolves.toEqual({ kind: 'error', message: ENDED });

    // Again, but a typed answer has taken over the tracker before Stop.
    await agree();
    await getMeeting().start(OVERLAY);
    h.onTurn!({ kind: 'end', turnIndex: 1, text: 'and the worker' });
    let release!: () => void;
    h.ask = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
    const again = h.handle.get(IPC.meetingAsk)!(ev, 2);
    await new Promise((r) => setTimeout(r, 0));
    askTracker.begin(ev.sender, 'answer:error', undefined, 3);
    h.cancel = vi.fn();
    getMeeting().stop();
    expect(h.cancel).not.toHaveBeenCalled();
    release();
    await again;
  });

  it('a refused Ask stops the answer this window already had running (default path)', async () => {
    const { getMeeting, registerMeetingIpc } = await load();
    const { askTracker } = await import('../../../../src/main/services/ask/ask-tracker');
    registerMeetingIpc();
    const ev = event();
    await agree();
    await getMeeting().start(OVERLAY); // listening, nothing heard
    askTracker.begin(ev.sender, 'answer:error', undefined, 1);
    await expect(h.handle.get(IPC.meetingAsk)!(ev, 2)).resolves.toEqual({
      kind: 'error',
      message: MSG_NOTHING_HEARD,
      reason: 'nothing-heard',
    });
    expect(h.cancel).toHaveBeenCalledTimes(1);
  });
});
