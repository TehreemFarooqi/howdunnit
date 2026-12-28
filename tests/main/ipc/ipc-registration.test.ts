import { beforeAll, describe, expect, it, vi } from 'vitest';
import type * as Handle from '../../../src/main/ipc/handle';
import type * as Secrets from '../../../src/main/services/config/secrets';
import type * as Contract from '../../../src/shared/ipc-contract';
import { SECRET_IDS } from '../../../src/shared/secret-ids';
import { tempDir } from '../../helpers/temp';

const h = vi.hoisted(() => ({ dir: '' }));

vi.mock('electron', () => ({
  app: { getPath: () => h.dir, getVersion: () => '0', quit: vi.fn(), isPackaged: false, getAppPath: () => h.dir },
  BrowserWindow: class {
    static getAllWindows(): unknown[] {
      return [];
    }
  },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  dialog: { showOpenDialog: vi.fn() },
  shell: { showItemInFolder: vi.fn() },
  clipboard: { writeText: vi.fn() },
  safeStorage: {},
}));
// No registration calls the agent loop, and this file is the only one that would load the four AI SDK packages through it.
vi.mock('../../../src/main/services/llm/ai-sdk', () => ({ runAgent: vi.fn() }));

let handle: typeof Handle;
let contract: typeof Contract;
let secretsStatus: typeof Secrets.secretsStatus;

// One registration for the whole file: importing the main-process graph and registering every channel once, not per test.
beforeAll(async () => {
  h.dir = tempDir('howdunnit-reg-');
  const { registerIpc } = await import('../../../src/main/ipc');
  handle = await import('../../../src/main/ipc/handle');
  contract = await import('../../../src/shared/ipc-contract');
  ({ secretsStatus } = await import('../../../src/main/services/config/secrets'));
  registerIpc();
});

describe('IPC registration', () => {
  it('registers every channel of the contract through handle(), with the contract schema', () => {
    const { registeredChannels, registeredSchema, registeredSendChannels, registeredSendSchema } = handle;
    const { INVOKE_ARGS, SEND_ARGS, ACCOUNT_CHANNELS, STORE_ONLY_CHANNELS, UPDATE_CHANNELS } = contract;
    const storeOnly: readonly string[] = [...ACCOUNT_CHANNELS, ...STORE_ONLY_CHANNELS, ...UPDATE_CHANNELS];
    // This is the GitHub build, which has no account: its channels are registered only in the Store build (account-flavour.test.ts).
    const own = Object.keys(INVOKE_ARGS).filter((c) => !storeOnly.includes(c));
    expect(registeredChannels()).toEqual(own.sort());
    for (const channel of registeredChannels()) {
      expect(registeredSchema(channel), channel).toBe(INVOKE_ARGS[channel as keyof typeof INVOKE_ARGS]);
    }
    expect(registeredSendChannels()).toEqual(Object.keys(SEND_ARGS).sort());
    for (const channel of registeredSendChannels()) {
      expect(registeredSendSchema(channel), channel).toBe((SEND_ARGS as Record<string, unknown>)[channel]);
    }
  });

  it('secret ids in the contract match the key store', () => {
    expect([...SECRET_IDS].sort()).toEqual(Object.keys(secretsStatus({ isPackaged: true, env: {} })).sort());
  });
});
