import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Settings } from '../../../src/shared/types';

const h = vi.hoisted(() => ({ dir: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => h.dir, getVersion: () => '0', getAppPath: () => '' },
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
// The wiring is the subject; the services it hands on (answers, the model providers, search, the project list, the index and its
// vectors) are not read here.
vi.mock('../../../src/main/services/ask/ask', () => ({ askQuestion: vi.fn() }));
vi.mock('../../../src/main/services/llm/registry', () => ({ getLlmProvider: vi.fn() }));
vi.mock('../../../src/main/services/meeting/cache-warm', () => ({ warmAnswerCache: vi.fn() }));
vi.mock('../../../src/main/services/meeting/cache-warm-default', () => ({ defaultWarmDeps: vi.fn() }));
vi.mock('../../../src/main/services/meeting/conversation-search', () => ({
  callContextForProject: vi.fn(),
  topicSearchForProject: vi.fn(),
}));
vi.mock('../../../src/main/services/project/projects', () => ({
  getProject: vi.fn(),
  indexPathFor: vi.fn(),
  readProject: vi.fn(),
  setActiveProject: vi.fn(),
}));
vi.mock('../../../src/main/services/notes/semantic', () => ({ embedderWhenLoaded: vi.fn(), warmSemantic: vi.fn() }));
vi.mock('../../../src/main/services/notes/semantic-sync', () => ({ holdIndex: vi.fn() }));
vi.mock('../../../src/main/services/project/indexer', () => ({ isIndexing: vi.fn() }));
vi.mock('../../../src/main/brain/index/store', () => ({ Store: class {} }));

const unused = {
  meeting: () => {
    throw new Error('not read');
  },
  notes: () => {
    throw new Error('not read');
  },
} as never;

// Each wiring takes an override when one is given and the real thing when it is not.
beforeEach(() => vi.resetModules());

describe('the meeting wiring takes its capture source from the overrides', () => {
  it('is loopback by default, and the override when one is given', async () => {
    const { realMeetingDeps } = await import('../../../src/main/services/meeting/meeting-wiring');
    expect(realMeetingDeps(unused).captureSource()).toBe('loopback');
    expect(realMeetingDeps(unused, { captureSource: 'silent' }).captureSource()).toBe('silent');
  });
});

describe('the notes wiring takes its run, model call and retries from the overrides', () => {
  it('uses the real run when none is given, and the given one otherwise', async () => {
    const { realNotesDeps } = await import('../../../src/main/services/notes/notes-wiring');
    expect(realNotesDeps(unused).run).toBeUndefined();
    const run = vi.fn();
    expect(realNotesDeps(unused, { notes: { llm: () => null, run } }).run).toBe(run);
  });
  it('has no forced retries unless they are given', async () => {
    const { realNotesDeps } = await import('../../../src/main/services/notes/notes-wiring');
    expect(realNotesDeps(unused).maxRetries).toBeUndefined();
    expect(realNotesDeps(unused, { maxRetries: 0 }).maxRetries).toBe(0);
  });
});

describe('the provider context takes its retries from the start-up setting', () => {
  const settings = { llm: { provider: 'anthropic' } } as unknown as Settings;
  it('leaves maxRetries out until a number is set, and passes it after', async () => {
    const { providerContext, setMaxRetries } = await import('../../../src/main/services/config/provider-context');
    expect(providerContext('anthropic', settings).maxRetries).toBeUndefined();
    setMaxRetries(0);
    expect(providerContext('anthropic', settings).maxRetries).toBe(0);
  });
  it('is set by configureServices from the overrides it is given', async () => {
    const { configureServices } = await import('../../../src/main/services/registry');
    const { providerContext } = await import('../../../src/main/services/config/provider-context');
    configureServices({ maxRetries: 1 });
    expect(providerContext('anthropic', settings).maxRetries).toBe(1);
  });
});
