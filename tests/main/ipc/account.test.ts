import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as AccountIpc from '../../../src/main/ipc/account';
import { tempDir } from '../../helpers/temp';
import { ACCOUNT_CHANNELS, CHANNEL_AUDIENCE, INVOKE_ARGS, IPC } from '../../../src/shared/ipc-contract';
import { settingsPatchSchema } from '../../../src/shared/settings-schema';
import { NOT_FROM_THIS_WINDOW } from '../../../src/main/ipc/handle';
import { MEETING_RUNNING } from '../../../src/main/services/project/consent-text';
import { PAYMENT_SENTENCES } from '../../../src/shared/payments';

const h = vi.hoisted(() => ({
  handle: new Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>>(),
  dir: '',
  agreed: new Set<string>(),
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

function fakeService(token = true) {
  return {
    status: vi.fn(async () => ({ signedIn: false as const })),
    startSignIn: vi.fn(async () => undefined),
    acceptPastedCode: vi.fn(async () => ({ ok: true as const })),
    signOut: vi.fn(async () => undefined),
    hasToken: vi.fn(() => token),
    plans: vi.fn(async () => ({ currency: 'USD', plans: [] })),
    checkout: vi.fn(async () => undefined),
    openBilling: vi.fn(async () => undefined),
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
  [IPC.accountUse]: [{ confirmedProjectIds: [] }],
  [IPC.accountHostedProjects]: [],
  [IPC.accountPlans]: [],
  [IPC.accountCheckout]: [{ plan: 'starter', period: 'month' }],
  [IPC.accountBilling]: [],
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
      [IPC.accountHostedProjects, ['x']],
      [IPC.accountPlans, ['x']],
      [IPC.accountBilling, ['x']],
      [IPC.accountCheckout, []],
      [IPC.accountCheckout, ['starter']],
      [IPC.accountCheckout, [{ plan: 'starter' }]],
      [IPC.accountCheckout, [{ period: 'month' }]],
      [IPC.accountCheckout, [{ plan: 'starter', period: 'week' }]],
      [IPC.accountCheckout, [{ plan: 'sta rter', period: 'month' }]],
      [IPC.accountCheckout, [{ plan: '', period: 'month' }]],
      [IPC.accountCheckout, [{ plan: 'a'.repeat(65), period: 'month' }]],
      [IPC.accountCheckout, [{ plan: 'starter', period: 'month', url: 'https://evil.example/' }]],
      [IPC.accountPasteCode, []],
      [IPC.accountPasteCode, [5]],
      [IPC.accountPasteCode, ['a'.repeat(201)]],
      [IPC.accountPasteCode, ['a', 'b']],
      [IPC.accountUse, []],
      [IPC.accountUse, ['p1']],
      [IPC.accountUse, [{}]],
      [IPC.accountUse, [{ confirmedProjectIds: 'p1' }]],
      [IPC.accountUse, [{ confirmedProjectIds: [1] }]],
      [IPC.accountUse, [{ confirmedProjectIds: ['a'.repeat(201)] }]],
      [IPC.accountUse, [{ confirmedProjectIds: Array(501).fill('p') }]],
      [IPC.accountUse, [{ confirmedProjectIds: [], model: 'x' }]],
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
  it.each([[IPC.accountSignIn], [IPC.accountPasteCode], [IPC.accountSignOut], [IPC.accountUse], [IPC.accountCheckout]])(
    '%s is refused and the service is not called',
    async (channel) => {
      await registerReal([{ id: 'p1', name: 'one' }]);
      h.agreed.add('p1');
      state.meeting = true;
      await expect(invoke(channel, event(MAIN), ...ARGS_OK[channel])).rejects.toThrow(MEETING_RUNNING);
      for (const fn of Object.values(svc)) expect(fn).not.toHaveBeenCalled();
      const { settings } = await import('../../../src/main/services/config/settings');
      expect(settings().get().llm.provider).not.toBe('howdunnit');
    },
  );

  it('reading the status or the project list is not refused', async () => {
    await registerReal([]);
    state.meeting = true;
    await expect(invoke(IPC.accountStatus, event(MAIN))).resolves.toEqual({ signedIn: false });
    await expect(invoke(IPC.accountHostedProjects, event(MAIN))).resolves.toEqual([]);
  });
});

describe('plans and payment', () => {
  it('account:plans passes the service its call and returns what it read', async () => {
    const list = { currency: 'USD', plans: [] };
    svc.plans.mockResolvedValue(list);
    await registerReal([]);
    expect(await invoke(IPC.accountPlans, event(MAIN))).toBe(list);
  });

  it('account:checkout hands the service the plan and period and nothing else, and resolves with nothing', async () => {
    await registerReal([]);
    expect(await invoke(IPC.accountCheckout, event(MAIN), { plan: 'pro', period: 'year' })).toBeUndefined();
    expect(svc.checkout).toHaveBeenCalledWith({ plan: 'pro', period: 'year' });
  });

  it('account:billing asks the service to open the billing page', async () => {
    await registerReal([]);
    expect(await invoke(IPC.accountBilling, event(MAIN))).toBeUndefined();
    expect(svc.openBilling).toHaveBeenCalledOnce();
  });

  it.each([
    ['plans', IPC.accountPlans, 'plans'],
    ['checkout', IPC.accountCheckout, 'checkout'],
    ['billing', IPC.accountBilling, 'openBilling'],
  ] as const)('a failed %s call reaches the window as the sentence for its code', async (_n, channel, method) => {
    const { PaymentError } = await import('../../../src/main/services/account/payments');
    (svc[method] as ReturnType<typeof vi.fn>).mockRejectedValue(new PaymentError('already_subscribed'));
    await registerReal([]);
    await expect(invoke(channel, event(MAIN), ...ARGS_OK[channel])).rejects.toThrow(
      PAYMENT_SENTENCES.already_subscribed,
    );
  });

  it('reading the plans and opening billing are not refused during a meeting', async () => {
    await registerReal([]);
    state.meeting = true;
    await expect(invoke(IPC.accountPlans, event(MAIN))).resolves.toBeDefined();
    await expect(invoke(IPC.accountBilling, event(MAIN))).resolves.toBeUndefined();
  });
});

describe('account:hosted-projects and account:use', () => {
  const projects = [
    { id: 'p1', name: 'one' },
    { id: 'p2', name: 'two' },
    { id: 'p3', name: 'three' },
  ];

  it('lists the prepared projects, by id and name, and not the others', async () => {
    await registerReal(projects);
    h.agreed.add('p1');
    h.agreed.add('p3');
    expect(await invoke(IPC.accountHostedProjects, event(MAIN))).toEqual([
      { id: 'p1', name: 'one' },
      { id: 'p3', name: 'three' },
    ]);
  });

  it('refuses when not signed in, and writes nothing', async () => {
    svc.hasToken.mockReturnValue(false);
    const settings = await registerReal(projects);
    h.agreed.add('p1');
    const before = settings().get().llm;
    expect(await invoke(IPC.accountUse, event(MAIN), { confirmedProjectIds: ['p1'] })).toEqual({
      ok: false,
      reason: 'not-signed-in',
    });
    expect(settings().get().llm).toEqual(before);
  });

  it.each([
    ['one missing', ['p1']],
    ['one extra', ['p1', 'p2', 'p3']],
    ['a repeated id for a missing one', ['p1', 'p1']],
    ['a repeat on top of a full list', ['p1', 'p2', 'p2']],
    ['an unknown id', ['p1', 'zz']],
    ['nothing', []],
  ])('refuses when the confirmed ids differ from the prepared ones: %s', async (_name, confirmed) => {
    const settings = await registerReal(projects);
    h.agreed.add('p1');
    h.agreed.add('p2');
    const before = settings().get().llm;
    expect(await invoke(IPC.accountUse, event(MAIN), { confirmedProjectIds: confirmed })).toEqual({
      ok: false,
      reason: 'projects-changed',
    });
    expect(settings().get().llm).toEqual(before);
  });

  it('switches the provider and its answer model when the ids are exactly the prepared ones, in any order', async () => {
    const settings = await registerReal(projects);
    h.agreed.add('p1');
    h.agreed.add('p2');
    expect(await invoke(IPC.accountUse, event(MAIN), { confirmedProjectIds: ['p2', 'p1'] })).toEqual({ ok: true });
    expect(settings().get().llm).toMatchObject({ provider: 'howdunnit', model: 'claude-sonnet-5-5' });
    // What is saved on disk is what the next start reads.
    const { readFileSync } = await import('node:fs');
    expect(JSON.parse(readFileSync(join(h.dir, 'settings.json'), 'utf8')).llm.provider).toBe('howdunnit');
  });

  it('accepts an empty confirmation when no project is prepared', async () => {
    const settings = await registerReal(projects);
    expect(await invoke(IPC.accountUse, event(MAIN), { confirmedProjectIds: [] })).toEqual({ ok: true });
    expect(settings().get().llm.provider).toBe('howdunnit');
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
    await expect(invoke(IPC.settingsSet, event(MAIN), { llm: { provider: 'howdunnit' } })).rejects.toThrow(
      /invalid arguments/,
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
