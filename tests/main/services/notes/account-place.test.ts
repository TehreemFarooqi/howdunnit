import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountRun } from '../../../../src/main/services/account/run-log';
import { settings } from '../../../../src/main/services/config/settings';
import { accountProjectNumber, accountProjectOf, addProject } from '../../../../src/main/services/project/projects';
import { realNotesDeps } from '../../../../src/main/services/notes/notes-wiring';
import type { ServerAccountStatus } from '../../../../src/shared/types';
import { setup, settled } from '../../../helpers/notes-service';
import { tempDir } from '../../../helpers/temp';

// A project the account refuses for want of a place keeps its number with the account only when the account may hold
// a place under it. A number that is kept is taken to hold a place, so the project is not refused before it is read.

const h = vi.hoisted(() => ({ dir: '' }));
vi.mock('electron', () => ({ app: { getPath: () => h.dir, isPackaged: false }, dialog: {} }));
vi.mock('../../../../src/shared/flavour', () => ({
  FLAVOUR: 'store',
  accountAvailable: () => true,
  BUILT_SERVER_ORIGIN: null,
}));

const account = (used: number, limit: number): ServerAccountStatus => ({
  signedIn: true,
  email: 'a@b.test',
  status: 'active',
  plan: { id: 'starter', name: 'Starter' },
  limits: { meetingMinutes: 240, typedQuestions: 0, projects: limit },
  used: { meetingMinutes: 0, typedQuestions: 0, projects: used },
  projectWorkUsed: false,
  answersUsedUp: false,
  resetsAt: null,
});

const noPlace = (): Error =>
  Object.assign(new Error('m'), {
    statusCode: 402,
    responseBody: JSON.stringify({ type: 'error', error: { type: 'projects_used', message: 'm' } }),
  });

const run: AccountRun = {
  tag: { kind: 'preparation', id: 'run-0', project: 'ab'.repeat(16) },
  refused: () => undefined,
  end: () => undefined,
};

beforeEach(() => {
  h.dir ||= tempDir('place-');
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

/** A project on the list with its number, and a build of it that the account refuses for want of a place. */
async function refused(read: () => Promise<ServerAccountStatus>, save?: () => void) {
  const folder = join(tempDir('folder-'), 'project');
  mkdirSync(folder);
  settings().set({ llm: { provider: 'howdunnit' } });
  const { id } = addProject(folder);
  const number = accountProjectNumber(id);
  const real = realNotesDeps({
    meeting: () => ({ status: () => ({ state: 'idle' }) }) as never,
    account: () => ({ status: read }),
  });
  const s = setup({
    hasKey: () => true,
    startRun: () => run,
    run: async () => {
      throw noPlace();
    },
    plan: real.plan,
    forgetProjectPlace: () => (save ?? (() => real.forgetProjectPlace!(id)))(),
  });
  s.state.provider = 'howdunnit';
  s.svc.grantConsent('p1');
  await s.svc.build('p1');
  await settled(s.svc);
  expect(s.svc.status('p1')).toMatchObject({ running: false, last: { reason: 'error' } });
  return { id, number };
}

describe('a project the account has no place for', () => {
  it('loses its number when not more projects than places are held: the account holds none for it', async () => {
    const { id } = await refused(async () => account(2, 2));
    expect(accountProjectOf(id)).toBeNull();
  });

  it('keeps its number when more projects than places are held: one of them may be this one', async () => {
    const { id, number } = await refused(async () => account(3, 2));
    expect(accountProjectOf(id)).toBe(number);
  });

  it('keeps its number when the account cannot be read', async () => {
    const { id, number } = await refused(() => Promise.reject(new Error('offline')));
    expect(accountProjectOf(id)).toBe(number);
  });

  it('ends its build all the same when the settings file cannot be saved', async () => {
    await refused(
      async () => account(1, 2),
      () => {
        throw new Error('EPERM');
      },
    );
  });
});
