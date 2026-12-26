import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tempDir } from '../../helpers/temp';
import { IPC } from '../../../src/shared/ipc-contract';

// The Store build offers one way to answer and listen: the Howdunnit account. No channel there takes an own key, tests one, or lists
// what an own-key provider offers, whatever a page sends. The GitHub build keeps every one of them.
import { VALUE_REFUSED } from '../../../src/main/ipc/handle';

const h = vi.hoisted(() => ({
  handle: new Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>>(),
  dir: '',
  stored: [] as string[],
  llmCalls: [] as string[],
  sttCalls: [] as string[],
}));

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => h.dir, getVersion: () => '0', getAppPath: () => h.dir, quit: vi.fn() },
  ipcMain: {
    on: vi.fn(),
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
// What the handlers would reach is recorded; the vendors themselves are not needed here.
vi.mock('../../../src/main/services/config/secrets', () => ({
  setSecret: vi.fn(async (id: string) => void h.stored.push(id)),
  // The real function reads the key store; the handler's own list of slots is what is under test, so the stand-in reports each slot it is asked about.
  secretsStatus: vi.fn(() => ({})),
  redactStoredSecrets: (text: string) => text,
}));
vi.mock('../../../src/main/services/config/provider-context', () => ({ providerContext: () => ({}) }));
vi.mock('../../../src/main/services/config/settings', () => ({ settings: () => ({ get: () => ({}) }) }));
vi.mock('../../../src/main/services/llm/registry', () => ({
  getLlmProvider: (id: string) => {
    h.llmCalls.push(id);
    return { listModels: async () => [], verify: async () => ({ ok: true }) };
  },
  listLlmProviders: () => [],
}));
vi.mock('../../../src/main/services/stt/registry', () => ({
  getSttProvider: (id: string) => {
    h.sttCalls.push(id);
    return { verify: async () => ({ ok: true }) };
  },
  listSttProviders: () => [],
}));

const MAIN = 2;
const rendererDir = join(tmpdir(), 'howdunnit-app', 'out', 'renderer');
const mainEvent = {
  sender: { id: MAIN, isDestroyed: () => false, send: vi.fn() },
  senderFrame: { url: pathToFileURL(join(rendererDir, 'app', 'index.html')).href, parent: null },
};
const call = (channel: string, ...args: unknown[]) => h.handle.get(channel)!(mainEvent, ...args);
const outcome = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (err: Error) => err.message,
  );

async function register(flavour: 'github' | 'store'): Promise<void> {
  vi.resetModules();
  h.handle.clear();
  h.stored = [];
  h.llmCalls = [];
  h.sttCalls = [];
  h.dir = tempDir('store-refuses-keys-');
  vi.doMock('../../../src/shared/flavour', () => ({ FLAVOUR: flavour, accountAvailable: () => flavour === 'store' }));
  const handleMod = await import('../../../src/main/ipc/handle');
  handleMod.setSenderPolicy({ devOrigin: null, rendererDir });
  handleMod.setWindowIds({ main: () => MAIN, bar: () => null });
  const { registerSecretsIpc } = await import('../../../src/main/ipc/secrets');
  const { registerProviderIpc } = await import('../../../src/main/ipc/providers');
  registerSecretsIpc(() => false);
  registerProviderIpc();
}

beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => undefined));
afterEach(() => vi.doUnmock('../../../src/shared/flavour'));

const OWN_KEY_IDS = ['anthropic', 'openai', 'gemini', 'openai-compatible', 'deepgram'];

describe('the Store build takes no own key', () => {
  it.each(OWN_KEY_IDS)('secrets:set refuses the %s key and stores nothing', async (id) => {
    await register('store');
    expect(await outcome(call(IPC.secretsSet, id, 'a-value'))).toBe(VALUE_REFUSED);
    expect(await outcome(call(IPC.secretsSet, id, ''))).toBe(VALUE_REFUSED); // clearing one is refused as well
    expect(h.stored).toEqual([]);
  });

  it('secrets:set refuses the account token id too: a page never writes it', async () => {
    await register('store');
    expect(await outcome(call(IPC.secretsSet, 'howdunnit', 'x'))).toBe(VALUE_REFUSED);
    expect(h.stored).toEqual([]);
  });

  it('the schema names no key slot a page may write', async () => {
    vi.resetModules();
    vi.doMock('../../../src/shared/flavour', () => ({ FLAVOUR: 'store', accountAvailable: () => true }));
    const { PAGE_SECRET_IDS } = await import('../../../src/shared/secret-ids');
    expect(PAGE_SECRET_IDS).toEqual([]);
  });

  it.each(OWN_KEY_IDS.filter((id) => id !== 'deepgram'))(
    'provider:verify and models:list refuse the %s provider before any vendor is reached',
    async (id) => {
      await register('store');
      expect(await outcome(call(IPC.providerVerify, 'llm', id))).toMatch(/not offered|not available/i);
      expect(await outcome(call(IPC.modelsList, id))).toMatch(/not offered|not available/i);
      expect(h.llmCalls).toEqual([]);
    },
  );

  it('provider:verify refuses the speech provider that takes a key', async () => {
    await register('store');
    expect(await outcome(call(IPC.providerVerify, 'stt', 'deepgram'))).toMatch(/not offered|not available/i);
    expect(h.sttCalls).toEqual([]);
  });

  it('provider:verify and models:list still serve the account provider', async () => {
    await register('store');
    expect(await outcome(call(IPC.providerVerify, 'llm', 'howdunnit'))).toBe('ok');
    expect(await outcome(call(IPC.modelsList, 'howdunnit'))).toBe('ok');
    expect(h.llmCalls).toEqual(['howdunnit', 'howdunnit']);
  });
});

describe('the GitHub build keeps every own-key channel', () => {
  it.each(OWN_KEY_IDS)('secrets:set stores the %s key', async (id) => {
    await register('github');
    expect(await outcome(call(IPC.secretsSet, id, 'a-value'))).toBe('ok');
    expect(h.stored).toEqual([id]);
  });

  it('secrets:set still refuses an id that is not a key slot', async () => {
    await register('github');
    expect(await outcome(call(IPC.secretsSet, 'howdunnit', 'x'))).toBe(VALUE_REFUSED);
    expect(await outcome(call(IPC.secretsSet, 'nothing', 'x'))).toBe(VALUE_REFUSED);
    expect(h.stored).toEqual([]);
  });

  it('the key slots a page may write are every one the key store holds', async () => {
    vi.resetModules();
    vi.doMock('../../../src/shared/flavour', () => ({ FLAVOUR: 'github', accountAvailable: () => false }));
    const { PAGE_SECRET_IDS, SECRET_IDS } = await import('../../../src/shared/secret-ids');
    expect([...PAGE_SECRET_IDS]).toEqual([...SECRET_IDS]);
  });

  it('provider:verify and models:list reach the provider they are asked about', async () => {
    await register('github');
    expect(await outcome(call(IPC.providerVerify, 'llm', 'anthropic'))).toBe('ok');
    expect(await outcome(call(IPC.modelsList, 'gemini'))).toBe('ok');
    expect(await outcome(call(IPC.providerVerify, 'stt', 'deepgram'))).toBe('ok');
    expect(h.llmCalls).toEqual(['anthropic', 'gemini']);
    expect(h.sttCalls).toEqual(['deepgram']);
  });
});
