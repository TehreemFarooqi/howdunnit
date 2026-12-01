import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  llm: { provider: 'ollama', model: 'm', endpoints: { ollama: { baseURL: '' } } } as {
    provider: string;
    model: string;
    endpoints: Record<string, { baseURL: string }>;
  },
  caches: false,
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
vi.mock('../../../../src/main/services/config/settings', () => ({
  settings: () => ({
    get: () => ({
      llm: h.llm,
      meeting: { microphone: false, autoAnswer: false, hideFromScreenShare: false },
      stt: { provider: 'deepgram' },
    }),
  }),
}));
vi.mock('../../../../src/main/services/config/secrets', () => ({ getSecret: () => 'k' }));
vi.mock('../../../../src/main/services/llm/registry', () => ({
  getLlmProvider: (id: string) => {
    if (id === 'unknown') throw new Error('no such provider');
    return { displayName: id, capabilities: { promptCaching: h.caches } };
  },
}));
vi.mock('../../../../src/main/services/ask/ask', () => ({ askQuestion: vi.fn() }));
vi.mock('../../../../src/main/services/meeting/cache-warm', () => ({ warmAnswerCache: vi.fn() }));
vi.mock('../../../../src/main/services/meeting/cache-warm-default', () => ({ defaultWarmDeps: vi.fn() }));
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

const live = async () => {
  const { realAgreeDeps } = await import('../../../../src/main/services/meeting/meeting-wiring');
  return realAgreeDeps(() => ({ llmGap: () => null, usable: () => true })).live();
};

beforeEach(() => {
  vi.resetModules();
  h.llm = { provider: 'ollama', model: 'm', endpoints: { ollama: { baseURL: '' } } };
  h.caches = false;
});

describe('what the before-you-start screen is written from', () => {
  it('names no host for the default Ollama address or localhost, and the host and port for another machine', async () => {
    expect((await live()).answersHost).toBeNull();
    h.llm.endpoints.ollama!.baseURL = 'http://localhost:11434';
    expect((await live()).answersHost).toBeNull();
    h.llm.endpoints.ollama!.baseURL = 'http://user:pw@gpu-box.example:8080/secret/path?x=1';
    expect((await live()).answersHost).toBe('gpu-box.example:8080');
  });

  it('says the answers run on this PC only for an address on this PC', async () => {
    expect((await live()).answersHere).toBe(true);
    h.llm.endpoints.ollama!.baseURL = 'http://localhost:11434';
    expect((await live()).answersHere).toBe(true);
    h.llm.endpoints.ollama!.baseURL = 'http://gpu-box.example:8080';
    expect((await live()).answersHere).toBe(false);
    h.llm.provider = 'anthropic';
    expect((await live()).answersHere).toBe(false);
  });

  it('names no host for a hosted provider', async () => {
    h.llm.provider = 'anthropic';
    expect((await live()).answersHost).toBeNull();
  });

  it('says the cache request happens only when the provider caches prompts and a model is chosen', async () => {
    h.caches = true;
    expect((await live()).warmsCache).toBe(true);
    h.llm.model = '  ';
    expect((await live()).warmsCache).toBe(false);
    h.llm.model = 'm';
    h.caches = false;
    expect((await live()).warmsCache).toBe(false);
  });

  it('for an unknown provider id claims no cache request', async () => {
    h.llm.provider = 'unknown';
    expect((await live()).warmsCache).toBe(false);
  });
});
