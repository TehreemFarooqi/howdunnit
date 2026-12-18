import { describe, expect, it, vi } from 'vitest';
import { settings } from '../../../../src/main/services/config/settings';
import { realNotesDeps } from '../../../../src/main/services/notes/notes-wiring';

// Only realNotesDeps is read here, so what notes-wiring imports to do its work is stubbed.
vi.mock('../../../../src/main/brain/index/store', () => ({ Store: class {} }));
vi.mock('../../../../src/main/services/project/indexer', () => ({ isIndexing: vi.fn() }));
vi.mock('../../../../src/main/services/llm/registry', () => ({ getLlmProvider: vi.fn() }));
vi.mock('../../../../src/main/services/notes/semantic', () => ({ embedderWhenLoaded: vi.fn() }));
vi.mock('../../../../src/main/services/notes/semantic-sync', () => ({ holdIndex: vi.fn() }));
vi.mock('../../../../src/main/services/config/settings', () => ({ settings: vi.fn() }));
// The account provider exists only in the Store build.
vi.mock('../../../../src/shared/flavour', () => ({ FLAVOUR: 'store', accountAvailable: () => true }));

describe('the shared instances of the main process', () => {
  it('the notes service counts a meeting as running exactly while it starts or listens', () => {
    for (const [state, running] of [
      ['idle', false],
      ['starting', true],
      ['listening', true],
      ['error', false],
    ] as const) {
      expect(realNotesDeps({ meeting: () => ({ status: () => ({ state }) }) }).meetingActive(), state).toBe(running);
    }
  });
});

describe('the plan check of the notes service', () => {
  const meeting = () => ({ status: () => ({ state: 'idle' as const }) });
  const active = {
    signedIn: true as const,
    email: 'a@b.test',
    status: 'active' as const,
    plan: { id: 'starter', name: 'Starter' },
    limits: { meetingMinutes: 240, typedQuestions: 500, newPages: 30, pageUpdates: 60, projects: 2 },
    used: { meetingMinutes: 0, typedQuestions: 0, newPages: 4, pageUpdates: 10 },
    resetsAt: '2027-01-01T00:00:00.000Z',
  };
  const chosen = (provider: string): void => {
    vi.mocked(settings).mockReturnValue({ get: () => ({ llm: { provider }, projects: [] }) } as never);
  };

  it('with the account provider, is the room the account reports', async () => {
    chosen('howdunnit');
    const reader = { status: vi.fn(async () => active) };
    const deps = realNotesDeps({ meeting, account: () => reader });
    expect(await deps.plan!()).toEqual({
      kind: 'room',
      room: { newPages: 26, pageUpdates: 50 },
      projects: { limit: 2 },
    });
  });

  it('with any other provider, is no check and the account is never asked', async () => {
    chosen('anthropic');
    const reader = { status: vi.fn(async () => active) };
    expect(await realNotesDeps({ meeting, account: () => reader }).plan!()).toEqual({ kind: 'none' });
    expect(reader.status).not.toHaveBeenCalled();
  });

  it('an account that cannot be read, or is not there, is no check', async () => {
    chosen('howdunnit');
    const failing = { status: vi.fn(async () => Promise.reject(new Error('offline'))) };
    expect(await realNotesDeps({ meeting, account: () => failing }).plan!()).toEqual({ kind: 'none' });
    expect(await realNotesDeps({ meeting, account: () => null }).plan!()).toEqual({ kind: 'none' });
    expect(await realNotesDeps({ meeting }).plan!()).toEqual({ kind: 'none' });
  });
});
