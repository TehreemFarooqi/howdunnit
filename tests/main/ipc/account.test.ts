import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as AccountIpc from '../../../src/main/ipc/account';
import { tempDir } from '../../helpers/temp';
import { ACCOUNT_CHANNELS, CHANNEL_AUDIENCE, INVOKE_ARGS, IPC } from '../../../src/shared/ipc-contract';
import { settingsPatchSchema } from '../../../src/shared/settings-schema';
import { NOT_FROM_THIS_WINDOW, VALUE_REFUSED } from '../../../src/main/ipc/handle';
import { MEETING_RUNNING } from '../../../src/main/services/project/consent-text';

const h = vi.hoisted(() => ({
  handle: new Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>>(),
  dir: '',
  agreed: new Set<string>(),
}));

// The account is the Store build's one answers provider.
vi.mock('../../../src/shared/flavour', () => ({ FLAVOUR: 'store', accountAvailable: () => true }));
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
// Which projects are prepared is the notes service's answer; the rest of the registry is not needed here.
vi.mock('../../../src/main/services/registry', () => ({
  getNotes: () => ({ agreed: (id: string) => h.agreed.has(id) }),
}));

const MAIN = 2;
const BAR = 1;
const rendererDir = join(tmpdir(), 'howdunnit-app', 'out', 'renderer');
const page = (name: string) => pathToFileURL(join(rendererDir, name, 'index.html')).href;
const event = (id: number, url = page('app')) => ({
  sender: { id, isDestroyed: () => false, send: vi.fn() },
  senderFrame: { url, parent: null },
});

function fakeService() {
  return {
    status: vi.fn(async () => ({ signedIn: false as const })),
    startSignIn: vi.fn(async () => undefined),
    acceptPastedCode: vi.fn(async () => ({ ok: true as const })),
    signOut: vi.fn(async () => undefined),
    openWeb: vi.fn(async () => undefined),
  };
}

let mod: typeof AccountIpc;
let state: { meeting: boolean };
let svc: ReturnType<typeof fakeService>;
const invoke = (channel: string, e: unknown, ...args: unknown[]) => h.handle.get(channel)!(e, ...args);

beforeEach(async () => {
  h.dir = tempDir('account-ipc-');
  h.handle.clear();
  h.agreed = new Set();
  state = { meeting: false };
  vi.resetModules();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const handleMod = await import('../../../src/main/ipc/handle');
  handleMod.setSenderPolicy({ devOrigin: null, rendererDir });
  handleMod.setWindowIds({ main: () => MAIN, bar: () => BAR });
  mod = await import('../../../src/main/ipc/account');
  svc = fakeService();
});

/** Registers with the real dependencies (settings in a temp folder, projects from the settings, prepared ones from the notes stand-in). */
async function registerReal(projects: { id: string; name: string }[]) {
  const { settings } = await import('../../../src/main/services/config/settings');
  settings().set({ projects: projects.map((p) => ({ ...p, path: `C:\\work\\${p.name}` })) });
  mod.registerAccountIpc(mod.realAccountDeps(svc as never, () => state.meeting));
  return settings;
}

const ARGS_OK: Record<string, unknown[]> = {
  [IPC.accountStatus]: [],
  [IPC.accountSignIn]: [],
  [IPC.accountPasteCode]: ['code'],
  [IPC.accountSignOut]: [],
  [IPC.accountOpenWeb]: ['pricing'],
};

const summaryBody = (status: 'pending' | 'active' | 'stopped') => ({
  email: 'a@b.test',
  status,
  plan: null,
  limits: null,
  used: { meetingMinutes: 0, typedQuestions: 0, newPages: 0, pageUpdates: 0 },
  resetsAt: '2027-01-01T00:00:00.000Z',
});

describe('the account channels: who may call and with what', () => {
  it('are for the main window only', () => {
    for (const c of ACCOUNT_CHANNELS) expect(CHANNEL_AUDIENCE[c], c).toBe('main');
  });

  it.each(ACCOUNT_CHANNELS)('%s refuses the bar and an unknown sender, and touches nothing', async (channel) => {
    await registerReal([]);
    for (const e of [event(BAR, page('overlay')), event(99)]) {
      await expect(invoke(channel, e, ...ARGS_OK[channel])).rejects.toThrow(NOT_FROM_THIS_WINDOW);
    }
    for (const fn of Object.values(svc)) expect(fn).not.toHaveBeenCalled();
  });

  it.each(ACCOUNT_CHANNELS)('%s refuses a page that is not one of ours', async (channel) => {
    await registerReal([]);
    await expect(invoke(channel, event(MAIN, 'https://evil.example/'), ...ARGS_OK[channel])).rejects.toThrow(
      /sender not allowed/,
    );
  });

  it('refuse arguments that do not match the contract', async () => {
    await registerReal([]);
    const bad: [string, unknown[]][] = [
      [IPC.accountStatus, ['x']],
      [IPC.accountSignIn, ['x']],
      [IPC.accountSignIn, [{ intent: 'x' }]],
      [IPC.accountSignIn, [{ intent: 'sign-up', extra: 1 }]],
      [IPC.accountSignIn, [{}]],
      [IPC.accountSignIn, [{ intent: 'sign-up' }, 'x']],
      [IPC.accountSignOut, [1]],
      [IPC.accountOpenWeb, []],
      [IPC.accountOpenWeb, ['billing']],
      [IPC.accountOpenWeb, ['Pricing']],
      [IPC.accountOpenWeb, ['/pricing']],
      [IPC.accountOpenWeb, ['https://evil.example/']],
      [IPC.accountOpenWeb, ['pricing?x=1']],
      [IPC.accountOpenWeb, [5]],
      [IPC.accountOpenWeb, [{ page: 'pricing' }]],
      [IPC.accountOpenWeb, ['pricing', 'account']],
      [IPC.accountOpenWeb, ['pricing', 'https://evil.example/']],
      [IPC.accountPasteCode, []],
      [IPC.accountPasteCode, [5]],
      [IPC.accountPasteCode, ['a'.repeat(201)]],
      [IPC.accountPasteCode, ['a', 'b']],
    ];
    for (const [channel, args] of bad) {
      await expect(invoke(channel, event(MAIN), ...args), `${channel} ${JSON.stringify(args)}`).rejects.toThrow(
        /invalid arguments/,
      );
    }
    for (const fn of Object.values(svc)) expect(fn).not.toHaveBeenCalled();
  });

  it('pass what the service answers back to the main window', async () => {
    await registerReal([]);
    expect(await invoke(IPC.accountStatus, event(MAIN))).toEqual({ signedIn: false });
    await invoke(IPC.accountSignIn, event(MAIN));
    expect(svc.startSignIn).toHaveBeenLastCalledWith(undefined);
    await invoke(IPC.accountSignIn, event(MAIN), { intent: 'sign-up' });
    expect(svc.startSignIn).toHaveBeenLastCalledWith('sign-up');
    await invoke(IPC.accountSignIn, event(MAIN), { intent: 'sign-in' });
    expect(svc.startSignIn).toHaveBeenLastCalledWith('sign-in');
    expect(await invoke(IPC.accountPasteCode, event(MAIN), 'abc')).toEqual({ ok: true });
    expect(svc.acceptPastedCode).toHaveBeenCalledWith('abc');
    await invoke(IPC.accountSignOut, event(MAIN));
    expect(svc.signOut).toHaveBeenCalledOnce();
  });
});

describe('a meeting running (T26)', () => {
  it.each([[IPC.accountSignIn], [IPC.accountPasteCode], [IPC.accountSignOut], [IPC.accountOpenWeb]])(
    '%s is refused and the service is not called',
    async (channel) => {
      await registerReal([{ id: 'p1', name: 'one' }]);
      h.agreed.add('p1');
      state.meeting = true;
      await expect(invoke(channel, event(MAIN), ...ARGS_OK[channel])).rejects.toThrow(MEETING_RUNNING);
      for (const fn of Object.values(svc)) expect(fn).not.toHaveBeenCalled();
    },
  );

  it('reading the status is not refused', async () => {
    await registerReal([]);
    state.meeting = true;
    await expect(invoke(IPC.accountStatus, event(MAIN))).resolves.toEqual({ signedIn: false });
  });
});

describe('opening the website', () => {
  it('account:open-web hands the service the page name and resolves with nothing', async () => {
    await registerReal([]);
    expect(await invoke(IPC.accountOpenWeb, event(MAIN), 'pricing')).toBeUndefined();
    expect(svc.openWeb).toHaveBeenLastCalledWith('pricing');
    expect(await invoke(IPC.accountOpenWeb, event(MAIN), 'account')).toBeUndefined();
    expect(svc.openWeb).toHaveBeenLastCalledWith('account');
  });

  it('account:open-web accepts the privacy page, also during a meeting', async () => {
    await registerReal([]);
    state.meeting = true;
    await expect(invoke(IPC.accountOpenWeb, event(MAIN), 'privacy')).resolves.toBeUndefined();
    expect(svc.openWeb).toHaveBeenLastCalledWith('privacy');
  });

  it('the account page may be opened during a meeting; the pricing page may not', async () => {
    await registerReal([]);
    state.meeting = true;
    await expect(invoke(IPC.accountOpenWeb, event(MAIN), 'account')).resolves.toBeUndefined();
    await expect(invoke(IPC.accountOpenWeb, event(MAIN), 'pricing')).rejects.toThrow(MEETING_RUNNING);
  });
});

describe('there is no channel that switches the answers provider', () => {
  it('none of the registered account channels sets the provider or lists projects for a switch', async () => {
    await registerReal([]);
    expect([...h.handle.keys()].filter((c) => c.startsWith('account:')).sort()).toEqual([...ACCOUNT_CHANNELS].sort());
    expect(h.handle.has('account:use')).toBe(false);
    expect(h.handle.has('account:hosted-projects')).toBe(false);
  });
});

describe('a page cannot choose the account provider through settings', () => {
  it('settings:set refuses llm.provider howdunnit, and writes nothing', async () => {
    const { registerSettingsIpc } = await import('../../../src/main/ipc/settings');
    const { settings } = await import('../../../src/main/services/config/settings');
    registerSettingsIpc(() => false);
    const before = settings().get().llm.provider;
    expect(settingsPatchSchema.safeParse({ llm: { provider: 'howdunnit' } }).success).toBe(false);
    expect(INVOKE_ARGS[IPC.settingsSet].safeParse([{ llm: { provider: 'howdunnit' } }]).success).toBe(false);
    // A settings screen shows this message, so it names no channel.
    await expect(invoke(IPC.settingsSet, event(MAIN), { llm: { provider: 'howdunnit' } })).rejects.toThrow(
      VALUE_REFUSED,
    );
    expect(settings().get().llm.provider).toBe(before);
  });
});

describe('the status carries the connected-project count', () => {
  it('adds the number to a readable status, and leaves other results alone', () => {
    const readable = { signedIn: true as const, ...summaryBody('active') };
    expect(mod.withProjects(readable, 2)).toEqual({ ...readable, projectsConnected: 2 });
    expect(mod.withProjects({ signedIn: false }, 2)).toEqual({ signedIn: false });
    expect(mod.withProjects({ signedIn: true, unavailable: 'unreadable' }, 2)).toEqual({
      signedIn: true,
      unavailable: 'unreadable',
    });
  });

  it('the status channel counts only projects whose notes agreement is on', async () => {
    svc.status.mockResolvedValue({ signedIn: true as const, ...summaryBody('active') } as never);
    await registerReal([
      { id: 'a', name: 'a' },
      { id: 'b', name: 'b' },
      { id: 'c', name: 'c' },
    ]);
    h.agreed.add('a');
    h.agreed.add('c');
    const res = await invoke(IPC.accountStatus, event(MAIN));
    expect((res as { projectsConnected: number }).projectsConnected).toBe(2);
  });
});
