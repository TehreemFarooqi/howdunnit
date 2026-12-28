import { tempDir } from '../../helpers/temp';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { INVOKE_ARGS, SEND_ARGS } from '../../../src/shared/ipc-contract';

// Built from pieces so no source line holds a key-shaped literal (secret scanners flag those).
const KEY = ['sk', 'ant', 'LEAKTEST', '0123456789abcdef'].join('-');
const OTHER_KEY = ['sk', 'openai', 'SETTEST', '0123456789abcdef'].join('-');
// The account's session token: the main process holds it, and no reply, rejection or event may carry it.
const SESSION = ['hd', 'session', 'LEAKTEST', '0123456789abcdef'].join('_');
const h = vi.hoisted(() => ({
  dir: '',
  apiName: '',
  frameUrl: '',
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  api: null as Record<string, (...a: unknown[]) => unknown> | null,
  pickDir: '',
  listeners: new Map<string, ((event: unknown, payload: unknown) => void)[]>(),
  sent: [] as [string, unknown][],
  /** Channels the preload used, and whether calls go to the handlers (false) or stop at the bridge (true). */
  used: { invoke: [] as string[], send: [] as string[] },
  /** Calls to the ipcRenderer methods a preload must not use: they skip the channel list. */
  forbidden: [] as string[],
  dry: false,
}));

vi.mock('electron', () => ({
  app: { getPath: () => h.dir, getVersion: () => '0.0.1', quit: vi.fn(), isPackaged: false, getAppPath: () => h.dir },
  BrowserWindow: class {
    static getAllWindows(): unknown[] {
      return [];
    }
  },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
      h.handlers.set(channel, fn);
    },
    on: vi.fn(),
  },
  ipcRenderer: {
    invoke: (channel: string, ...args: unknown[]) => {
      h.used.invoke.push(channel);
      if (h.dry) return Promise.resolve(undefined);
      const fn = h.handlers.get(channel);
      if (!fn) throw new Error(`no handler for ${channel}`);
      return Promise.resolve().then(() => fn(trustedEvent(), ...args));
    },
    send: (channel: string) => void h.used.send.push(channel),
    sendSync: (channel: string) => void h.forbidden.push(`sendSync ${channel}`),
    postMessage: (channel: string) => void h.forbidden.push(`postMessage ${channel}`),
    sendToHost: (channel: string) => void h.forbidden.push(`sendToHost ${channel}`),
    on: (channel: string, fn: (event: unknown, payload: unknown) => void) => {
      h.listeners.set(channel, [...(h.listeners.get(channel) ?? []), fn]);
    },
    removeListener: (channel: string, fn: (event: unknown, payload: unknown) => void) => {
      h.listeners.set(
        channel,
        (h.listeners.get(channel) ?? []).filter((f) => f !== fn),
      );
    },
  },
  dialog: { showOpenDialog: vi.fn(async () => ({ canceled: false, filePaths: [h.pickDir] })) },
  shell: { showItemInFolder: vi.fn() },
  clipboard: { writeText: vi.fn() },
  contextBridge: {
    exposeInMainWorld: (name: string, api: Record<string, (...a: unknown[]) => unknown>) => {
      h.apiName = name;
      h.api = api;
    },
  },
  safeStorage: {
    isAsyncEncryptionAvailable: vi.fn(async () => true),
    encryptStringAsync: vi.fn(async (s: string) => Buffer.from('enc:' + s)),
    decryptStringAsync: vi.fn(async (b: Buffer) => ({ result: b.toString().slice(4), shouldReEncrypt: false })),
  },
}));

/** The calls come from the main window; a channel that is for the bar only is refused, and its refusal holds no key either. */
const MAIN_ID = 1;

/** An event from the top frame of one of our own pages, as handle() requires. */
function trustedEvent(): unknown {
  return {
    sender: {
      id: MAIN_ID,
      isDestroyed: () => false,
      send: (channel: string, payload?: unknown) => void h.sent.push([channel, payload]),
    },
    senderFrame: { url: h.frameUrl, parent: null },
  };
}

// Methods that take arguments need sample values; methods called without
// arguments are in NO_ARGS; methods that only act (no returned data) are in
// NO_DATA. A method in none of the three fails the test, so a new preload
// method cannot dodge the check.
const SAMPLE_ARGS: Record<string, unknown[][]> = {
  settingsSet: [[{}]],
  secretsSet: [['openai', OTHER_KEY]],
  modelsList: [['anthropic'], ['gemini'], ['ollama']],
  providerVerify: [
    ['llm', 'anthropic'],
    ['llm', 'gemini'],
    ['stt', 'deepgram'],
  ],
  overlayResize: [[300]], // refused: the sample event is the main window, not the bar
  overlayCollapse: [[true]], // refused likewise
  // The id is filled in once a real project is stored (see beforeAll), so these handlers run past the membership check.
  projectCatchUp: [['']],
  projectIndexCancel: [['']],
  projectSetActive: [['']],
  projectRemove: [['abc123']], // an unknown project: refused with a fixed sentence
  // These run from the main window against an unknown project; whatever they return or refuse with must hold no key.
  projectDisclosure: [['abc123']],
  projectPrepare: [[{ projectId: 'abc123', fingerprint: '0123456789abcdef' }]],
  notesBuild: [['abc123']],
  notesStatus: [['abc123']],
  notesStop: [['abc123']],
  referenceReveal: [['abc123', 'src/a.ts']],
  answerCopy: [['an answer']],
  answerFeedback: [['0b6f8a7e-3c1d-4f5a-9e2b-7d4c1a2b3c4d', 'up']], // an id main never issued: refused with a fixed sentence
  askStart: [['', 'where is it?', 1]], // the id is filled in once a real project is stored
  askCancel: [[1]],
  meetingAsk: [[1], [2, true]],
  overlayAskInput: [[true]],
  meetingDisclosure: [['abc123']], // an unknown project: refused with a fixed sentence
  meetingAgree: [['abc123', '0123456789abcdef']], // an unknown project: refused with a fixed sentence
  meetingSetSource: [
    ['pc', false],
    ['mic', true],
  ], // the bar's call, here from the main window: refused
  audioTest: [[true, true, 'abc'], [false]], // start or end a test from the main window; the reply holds no key
  audioTestReport: [[{ mic: 1, pc: 0, micError: false, pcError: false }]], // the test window's call, here from the main window: refused
  // The account channels are registered below with the Store build's handlers and an account service holding a session token.
  accountPasteCode: [['abc']],
  accountOpenWeb: [['pricing']],
};
const NO_ARGS = new Set([
  'settingsGet',
  'secretsStatus',
  'providersList',
  'appInfo',
  'projectList',
  'projectPick',
  'meetingStart',
  'meetingStatus',
  'meetingCaptureFailed',
  'showMain',
  'hostPlatform',
  'accountStatus',
  'accountSignIn',
  'accountSignOut',
  'updateStatus',
  'updateRestart',
]);
const NO_DATA = new Set(['meetingStop', 'sendMeetingAudio']);

describe('no stored key is reachable through any IPC channel or preload method', () => {
  beforeAll(async () => {
    h.dir = tempDir('howdunnit-nokey-');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown) => {
        throw new Error(`request to ${String(url)}?key=${KEY} failed`);
      }),
    );
    const { initSecrets, setSecret } = await import('../../../src/main/services/config/secrets');
    await initSecrets();
    await setSecret('anthropic', KEY);
    await setSecret('gemini', KEY);
    await setSecret('deepgram', KEY);
    // The Store build: the account channels are registered, with the real service over a stored session token and a network that fails with the key in its text.
    vi.doMock('../../../src/shared/flavour', () => ({ FLAVOUR: 'store', accountAvailable: () => true }));
    const { AccountService } = await import('../../../src/main/services/account/account-service');
    const account = new AccountService({
      openExternal: async () => undefined,
      fetch: (...a: Parameters<typeof fetch>) => fetch(...a),
      now: () => Date.now(),
      host: () => 'https://api.howdunnit.com',
      readToken: () => SESSION,
      writeToken: async () => undefined,
      clearToken: async () => undefined,
      meetingActive: () => false,
      onChange: () => undefined,
    });
    const { registerIpc } = await import('../../../src/main/ipc');
    registerIpc(account, {
      status: () => ({ state: 'idle', version: null, lastCheckAt: null }),
      restart: () => ({ ok: false, reason: 'not-ready' }),
    } as never);
    const { setWindowIds } = await import('../../../src/main/ipc/handle');
    setWindowIds({ main: () => MAIN_ID, bar: () => null });
    h.pickDir = tempDir('howdunnit-nokey-project-');
    const { addProject } = await import('../../../src/main/services/project/projects');
    const { id } = addProject(h.pickDir);
    for (const name of ['projectCatchUp', 'projectIndexCancel', 'projectSetActive']) SAMPLE_ARGS[name] = [[id]];
    SAMPLE_ARGS.askStart = [[id, 'where is it?', 1]];
    const { defaultSenderPolicy } = await import('../../../src/main/ipc/handle');
    h.frameUrl = pathToFileURL(join(defaultSenderPolicy().rendererDir, 'overlay', 'index.html')).href;
    await import('../../../src/preload/index');
    return () => rmSync(h.dir, { recursive: true, force: true });
  });

  it('every preload method is covered by the test', () => {
    const unknown = Object.keys(h.api!).filter(
      (name) => !name.startsWith('on') && !NO_DATA.has(name) && !NO_ARGS.has(name) && !(name in SAMPLE_ARGS),
    );
    expect(unknown).toEqual([]);
  });

  it('every preload method result, rejection and name is free of the key', async () => {
    const api = h.api!;
    expect(api).toBeTruthy();
    expect(JSON.stringify(Object.keys(api))).not.toContain(KEY);
    const seen: { label: string; text: string }[] = [];
    for (const [name, fn] of Object.entries(api)) {
      if (name.startsWith('on') || NO_DATA.has(name)) continue;
      const calls = name in SAMPLE_ARGS ? SAMPLE_ARGS[name] : [[]];
      for (const args of calls) {
        let text: string;
        try {
          text = JSON.stringify(await fn(...args)) ?? 'undefined';
        } catch (err) {
          text = String((err as Error).message ?? err);
        }
        seen.push({ label: `${name}(${JSON.stringify(args)})`, text });
      }
    }
    expect(seen.length).toBeGreaterThan(5);
    // The ask handler ran for a stored project with no index: its events reach the window and carry no key.
    const asked = h.sent.filter(([channel]) => channel.startsWith('answer:'));
    expect(asked).toEqual([['answer:error', { requestId: 1, message: expect.any(String) }]]);
    expect(JSON.stringify(h.sent)).not.toContain(KEY);
    expect(JSON.stringify(h.sent)).not.toContain(OTHER_KEY);
    expect(JSON.stringify(h.sent)).not.toContain(SESSION);
    for (const { label, text } of seen) {
      expect(text, label).not.toContain(KEY);
      expect(text, label).not.toContain(OTHER_KEY);
      expect(text, label).not.toContain(SESSION);
    }
    // The account channels were reached and answered (not "no handler"): the same loop covered their replies.
    const account = seen.filter((s) => s.label.startsWith('account'));
    expect(account.length).toBeGreaterThanOrEqual(5);
    expect(account.filter((s) => s.text.includes('no handler'))).toEqual([]);
  });

  it("the preload exposes exactly the contract's channels: no handler without a method, none the other way", async () => {
    h.dry = true; // the calls stop at the bridge; only the channel each method names is recorded
    h.used.invoke.length = 0;
    h.used.send.length = 0;
    try {
      for (const [name, fn] of Object.entries(h.api!)) {
        if (name.startsWith('on')) continue;
        const args = SAMPLE_ARGS[name]?.[0] ?? (name === 'sendMeetingAudio' ? [new ArrayBuffer(2), 'others'] : []);
        try {
          await fn(...args);
        } catch {
          // Only the channel matters here.
        }
      }
    } finally {
      h.dry = false;
    }
    expect(h.forbidden).toEqual([]);
    expect([...new Set(h.used.invoke)].sort()).toEqual(Object.keys(INVOKE_ARGS).sort());
    expect([...new Set(h.used.send)].sort()).toEqual(Object.keys(SEND_ARGS).sort());
  });

  it('every on* event delivers its payload, free of the key, and can be unsubscribed', () => {
    const api = h.api!;
    const EVENTS: Record<string, [string, unknown]> = {
      onAccountChanged: ['account:changed', undefined],
      onUpdateChanged: ['update:changed', undefined],
      onAnswerDelta: ['answer:delta', { requestId: 1, text: 'some text' }],
      onAnswerReference: [
        'answer:reference',
        {
          requestId: 1,
          reference: { kind: 'code', blockId: 'S1', path: 'src/a.ts', startLine: 1, endLine: 2, date: '2026-10-01' },
        },
      ],
      onAnswerDone: [
        'answer:done',
        { requestId: 1, done: { usage: null, text: 'done', notFound: null, references: [] } },
      ],
      onAnswerError: ['answer:error', { requestId: 1, message: 'openai: auth (HTTP 401)' }],
      onForceAnswer: ['hotkey:force-answer', undefined],
      onToggleCollapse: ['hotkey:toggle-collapse', undefined],
      onAutoAnswer: ['meeting:auto-answer', undefined],
      onAutoPaused: ['meeting:auto-paused', undefined],
      onSettingsChanged: ['settings:changed', { setupDone: true }],
      onShowView: ['window:show-view', { view: 'settings', section: 'transcription', focus: 'stt-key' }],
      onMeetingState: ['meeting:state', { state: 'listening' }],
      onAudioTestStatus: ['meeting:audio-test-status', { running: false, testId: 1, reason: 'timeout' }],
      onMeetingEnded: ['meeting:ended', { message: 'The speech service disconnected, so the meeting ended.' }],
      onAnswerQuestion: ['answer:question', { requestId: 1, question: 'how does the queue work' }],
      onMeetingTranscript: ['meeting:transcript', { turns: [{ index: 0, text: 'where is the queue', final: true }] }],
      onProjectProgress: ['project:progress', { projectId: 'abc123', phase: 'code', done: 1, total: 4 }],
    };
    const methods = Object.keys(api).filter((n) => n.startsWith('on'));
    expect(methods.sort()).toEqual(Object.keys(EVENTS).sort()); // a new event cannot dodge this test
    for (const name of methods) {
      const [channel, payload] = EVENTS[name];
      const received: unknown[] = [];
      const off = (api[name] as (cb: (p: unknown) => void) => () => void)((p) => received.push(p));
      expect(typeof off, name).toBe('function');
      for (const listener of h.listeners.get(channel) ?? []) listener({}, payload);
      expect(received, name).toHaveLength(1);
      expect(JSON.stringify(received), name).not.toContain(KEY);
      off();
      expect(h.listeners.get(channel) ?? [], name).toHaveLength(0);
    }
  });

  /** Fails on any eight characters in a row of the key, so a cut or partly masked echo is caught as well as the whole key. */
  const holdsNoPartOf = (text: string, key: string): void => {
    const parts = Array.from({ length: key.length - 7 }, (_, at) => key.slice(at, at + 8));
    expect(parts.filter((part) => text.includes(part))).toEqual([]);
  };

  it('a failed verify shows no part of the key (the stubbed network error contains it)', async () => {
    for (const [kind, id] of SAMPLE_ARGS.providerVerify! as [string, string][]) {
      const result = (await h.api!.providerVerify(kind, id)) as { ok: boolean; message?: string };
      expect(result.ok, id).toBe(false);
      expect(result.message, id).toBeTruthy();
      holdsNoPartOf(JSON.stringify(result), KEY);
    }
  });

  it("a provider's own error text that holds the key is redacted before it reaches the page", async () => {
    const { getLlmProvider } = await import('../../../src/main/services/llm/registry');
    const { getSttProvider } = await import('../../../src/main/services/stt/registry');
    const echo = { ok: false, message: `upstream says: ${KEY} is not allowed` };
    vi.spyOn(getLlmProvider('anthropic'), 'verify').mockResolvedValueOnce(echo);
    vi.spyOn(getSttProvider('deepgram'), 'verify').mockResolvedValueOnce(echo);
    for (const [kind, id] of [
      ['llm', 'anthropic'],
      ['stt', 'deepgram'],
    ]) {
      const result = (await h.api!.providerVerify(kind, id)) as { message?: string };
      expect(result.message, id).toContain('[redacted]');
      holdsNoPartOf(JSON.stringify(result), KEY);
    }
  });

  it('exposes the bridge as window.howdunnit', () => {
    expect(h.apiName).toBe('howdunnit');
  });

  it('reports key status as booleans only', async () => {
    const status = (await h.api!.secretsStatus()) as Record<string, unknown>;
    expect(Object.values(status).every((v) => typeof v === 'boolean')).toBe(true);
    expect(status.anthropic).toBe(true);
  });
});
