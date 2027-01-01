import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LOWER_UUID } from '../../../../src/shared/account-listening';
import type { SttGrant, SttHandlers } from '../../../../src/main/services/stt/provider';

const h = vi.hoisted(() => ({
  store: true,
  llmProvider: 'howdunnit',
  deepgramKey: null as string | null,
  passes: [] as Array<[string, string]>,
  clientsMade: 0,
  inner: null as unknown,
}));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '', getVersion: () => '0', getAppPath: () => '' },
  ipcMain: { on: () => undefined, handle: () => undefined },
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
vi.mock('../../../../src/shared/flavour', () => ({
  get FLAVOUR() {
    return h.store ? 'store' : 'github';
  },
  accountAvailable: () => h.store,
}));
vi.mock('../../../../src/main/services/config/settings', () => ({
  settings: () => ({
    get: () => ({
      llm: { provider: h.llmProvider, model: 'm', endpoints: {} },
      meeting: { microphone: false, autoAnswer: false, hideFromScreenShare: false },
      stt: { provider: 'deepgram' },
    }),
  }),
}));
vi.mock('../../../../src/main/services/config/secrets', () => ({ getSecret: () => h.deepgramKey }));
vi.mock('../../../../src/main/services/llm/registry', () => ({
  getLlmProvider: (id: string) => ({ displayName: id, capabilities: { promptCaching: false } }),
}));
vi.mock('../../../../src/main/services/stt/registry', () => ({ getSttProvider: () => h.inner }));
vi.mock('../../../../src/main/services/account/listen-client', () => ({
  createListenClient: () => {
    h.clientsMade += 1;
    return {
      token: async (meetingId: string, stream: string) => {
        h.passes.push([meetingId, stream]);
        return { token: 'account-pass-'.padEnd(40, 'p'), expiresIn: 30, tag: 'tag_1', sessionId: 's' };
      },
      minute: async () => 'continue',
    };
  },
}));
vi.mock('../../../../src/main/services/ask/ask', () => ({ askQuestion: vi.fn() }));
vi.mock('../../../../src/main/services/meeting/cache-warm', () => ({ warmAnswerCache: vi.fn() }));
vi.mock('../../../../src/main/services/meeting/cache-warm-default', () => ({ defaultWarmDeps: vi.fn() }));
vi.mock('../../../../src/main/services/meeting/question-call', () => ({
  askQuestionCall: vi.fn(),
  defaultQuestionCallDeps: vi.fn(() => 'question deps'),
}));
vi.mock('../../../../src/main/services/meeting/conversation-search', () => ({
  callContextForProject: vi.fn(),
  topicSearchForProject: vi.fn(),
}));
vi.mock('../../../../src/main/services/project/projects', () => ({
  getProject: vi.fn(),
  indexPathFor: vi.fn(),
  readProject: vi.fn(),
  setActiveProject: vi.fn(),
}));
vi.mock('../../../../src/main/services/notes/semantic', () => ({ embedderWhenLoaded: vi.fn(), warmSemantic: vi.fn() }));
vi.mock('../../../../src/main/services/notes/semantic-sync', () => ({ holdIndex: vi.fn() }));
vi.mock('../../../../src/main/services/project/indexer', () => ({ isIndexing: vi.fn() }));
vi.mock('../../../../src/main/brain/index/store', () => ({ Store: class {} }));

const session = { sendAudio: () => true, close: () => undefined };
const makeInner = () => ({
  id: 'deepgram',
  name: 'Deepgram',
  displayName: 'Deepgram (Flux)',
  needsApiKey: true,
  verify: vi.fn(),
  open: vi.fn(async () => session),
  openWithGrant: vi.fn(async (_g: SttGrant, _h: SttHandlers) => session),
});
const handlers: SttHandlers = { onTurn: () => undefined, onClose: () => undefined };
const notes = () => ({ llmGap: () => null, usable: () => true, meetingEnded: () => {} });

async function wiring() {
  const m = await import('../../../../src/main/services/meeting/meeting-wiring');
  const meeting = await import('../../../../src/main/services/meeting/meeting');
  const reasons = await import('../../../../src/shared/account-reasons');
  const deps = m.realMeetingDeps({ meeting: () => ({ activeTopic: () => ({ ids: [] }) }) as never, notes });
  return { deps, live: m.realAgreeDeps(notes).live(), meeting, reasons };
}

beforeEach(() => {
  vi.resetModules();
  h.store = true;
  h.llmProvider = 'howdunnit';
  h.deepgramKey = null;
  h.passes = [];
  h.clientsMade = 0;
  h.inner = makeInner();
});

describe('account mode', () => {
  it('a meeting needs no Deepgram key', async () => {
    const { live } = await wiring();
    expect(live.hasKey).toBe(true);
  });

  it('each start gets its own meeting number and opens with a pass, never with a key', async () => {
    const { deps } = await wiring();
    await deps.sttProvider().open(handlers, 'pc');
    await deps.sttProvider().open(handlers, 'pc');
    const [a, b] = h.passes;
    expect(a![0]).toMatch(LOWER_UUID);
    expect(a![0]).not.toBe(b![0]);
    const inner = h.inner as ReturnType<typeof makeInner>;
    expect(inner.openWithGrant).toHaveBeenCalledTimes(2);
    expect(inner.open).not.toHaveBeenCalled();
  });

  it('a speech service that cannot be reached names no key', async () => {
    const { deps, reasons } = await wiring();
    expect(deps.openFailedMessage?.()).toBe(reasons.LISTEN_UNREACHABLE_SENTENCE);
  });
});

describe('the GitHub build', () => {
  it.each([['the GitHub build, even with a saved account provider', false, 'howdunnit']])(
    '%s: the registry provider as it is, no listen client, and a Deepgram key is needed',
    async (_n, store, provider) => {
      h.store = store;
      h.llmProvider = provider;
      const { deps, live, meeting } = await wiring();
      expect(live.hasKey).toBe(false);
      expect(deps.sttProvider()).toBe(h.inner);
      expect(h.clientsMade).toBe(0);
      expect(deps.openFailedMessage?.() ?? meeting.openFailedMessage('Deepgram')).toBe(
        meeting.openFailedMessage('Deepgram'),
      );
    },
  );
});

describe('the account run of a meeting, as the app is wired', () => {
  const run = {
    tag: { kind: 'meeting' as const, id: 'r-1', project: 'ab'.repeat(16) },
    refused: vi.fn(),
    end: vi.fn(),
  };

  it('numbers the listening with the run’s number', async () => {
    const { deps } = await wiring();
    await deps.sttProvider('the-run-number').open(handlers, 'pc');
    expect(h.passes[0]![0]).toBe('the-run-number');
  });

  it('goes with the question check', async () => {
    const { deps } = await wiring();
    const call = await import('../../../../src/main/services/meeting/question-call');
    deps.questionCall!({ projectId: 'p1' } as never, new AbortController().signal, run);
    expect(call.defaultQuestionCallDeps).toHaveBeenCalledWith(run);
    expect(call.askQuestionCall).toHaveBeenCalledWith('question deps', expect.anything(), expect.anything());
  });

  it('goes with the warm-up', async () => {
    const { deps } = await wiring();
    const defaults = await import('../../../../src/main/services/meeting/cache-warm-default');
    const warm = await import('../../../../src/main/services/meeting/cache-warm');
    vi.mocked(defaults.defaultWarmDeps).mockReturnValue('warm deps' as never);
    deps.warmCache!('p1', new AbortController().signal, run);
    expect(defaults.defaultWarmDeps).toHaveBeenCalledWith(run);
    expect(warm.warmAnswerCache).toHaveBeenCalledWith('p1', expect.anything(), 'warm deps');
  });

  it('goes with an early answer', async () => {
    const { deps } = await wiring();
    const ask = await import('../../../../src/main/services/ask/ask');
    vi.mocked(ask.askQuestion).mockResolvedValue(undefined);
    deps.startEarlyAnswer!({ projectId: 'p1', query: 'q', heard: ['q'], account: run });
    expect(ask.askQuestion).toHaveBeenCalledWith(expect.objectContaining({ account: run }));
  });
});
