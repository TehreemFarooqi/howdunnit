import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tempDir } from '../../helpers/temp';
import { ACCOUNT_CHANNELS, STORE_ONLY_CHANNELS, UPDATE_CHANNELS } from '../../../src/shared/ipc-contract';

const h = vi.hoisted(() => ({ dir: '', channels: new Set<string>() }));

vi.mock('electron', () => ({
  app: { getPath: () => h.dir, getVersion: () => '0', quit: vi.fn(), isPackaged: false, getAppPath: () => h.dir },
  BrowserWindow: class {
    static getAllWindows(): unknown[] {
      return [];
    }
  },
  ipcMain: { handle: (c: string) => void h.channels.add(c), on: vi.fn() },
  dialog: { showOpenDialog: vi.fn() },
  shell: { showItemInFolder: vi.fn() },
  clipboard: { writeText: vi.fn() },
  safeStorage: {},
}));
vi.mock('../../../src/main/services/llm/ai-sdk', () => ({ runAgent: vi.fn() }));

const service = {
  status: vi.fn(),
  startSignIn: vi.fn(),
  acceptPastedCode: vi.fn(),
  signOut: vi.fn(),
  hasToken: vi.fn(),
};

async function registered(flavour: 'github' | 'store', withService: boolean): Promise<string[]> {
  vi.resetModules();
  h.channels.clear();
  h.dir = tempDir('account-flavour-');
  vi.doMock('../../../src/shared/flavour', () => ({ FLAVOUR: flavour, accountAvailable: () => flavour === 'store' }));
  const { registerIpc } = await import('../../../src/main/ipc');
  registerIpc(withService ? (service as never) : null, { status: vi.fn(), restart: vi.fn() } as never);
  return [...h.channels]
    .filter((c) => ([...ACCOUNT_CHANNELS, ...STORE_ONLY_CHANNELS, ...UPDATE_CHANNELS] as readonly string[]).includes(c))
    .sort();
}

beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => undefined));

describe('the account channels exist only in the Store build', () => {
  it('the GitHub build registers none of them, even when handed a service', async () => {
    expect(await registered('github', true)).toEqual([]);
    expect(await registered('github', false)).toEqual([]);
  });

  it('the Store build registers all of them', async () => {
    expect(await registered('store', true)).toEqual(
      [...ACCOUNT_CHANNELS, ...STORE_ONLY_CHANNELS, ...UPDATE_CHANNELS].sort(),
    );
  });
});
