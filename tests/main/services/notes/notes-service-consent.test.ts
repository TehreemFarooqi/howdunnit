import { describe, expect, it, vi } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { CatchUp } from '../../../../src/main/services/notes/catch-up';
import { ProjectConnect } from '../../../../src/main/services/project/project-connect';
import type { NotesService } from '../../../../src/main/services/notes/notes';
import { type NotesDeps, BUILD_RUNNING } from '../../../../src/main/services/notes/notes';
import { readBuildRecord } from '../../../../src/main/services/notes/build-record';
import { buildNotes } from '../../../../src/main/services/notes/build/orchestrator';
import { settingsPatchSchema, sanitizeStoredSettings } from '../../../../src/shared/settings-schema';
import { DEFAULT_SETTINGS } from '../../../../src/shared/constants';
import { rawSql } from '../../../helpers/raw-sql';
import {
  dbPath,
  MODEL,
  usage,
  overview,
  FN,
  fixtureRun,
  goodRun,
  setup,
  storeRecord,
  settled,
} from '../../../helpers/notes-service';
import { PREPARE_FIRST } from '../../../../src/main/services/project/consent-text';

import type { NotesConsent } from '../../../../src/shared/types';

describe('consent', () => {
  it('the record type has no history flag: an agreement without history cannot be built', () => {
    // @ts-expect-error history is not a field of the agreement
    const withHistory: NotesConsent = { on: true, history: false };
    expect(withHistory.on).toBe(true);
  });

  it('grantConsent writes the agreement, which covers the history', () => {
    const { svc } = setup();
    expect(svc.status('p1').consent).toBeNull();
    svc.grantConsent('p1');
    expect(svc.status('p1').consent).toEqual({ on: true });
    const s = new Store(dbPath);
    expect(JSON.parse(s.meta.get('notes-consent') ?? '{}')).toEqual({ on: true, history: true });
    s.close();
  });

  it('no public method but grantConsent turns the agreement on, whatever the project is asked to do', async () => {
    const { svc } = setup();
    // Typed over every public member except grantConsent, so a method added to the service stops compiling until its call is listed here.
    const calls: Record<Exclude<keyof NotesService, 'grantConsent'>, () => unknown> = {
      llmGap: () => svc.llmGap(),
      agreed: () => svc.agreed('p1'),
      usable: () => svc.usable('p1'),
      status: () => svc.status('p1'),
      stop: () => svc.stop('p1'),
      blockedForGrant: () => svc.blockedForGrant('p1'),
      reportProblem: () => svc.reportProblem('p1', 'A sentence.'),
      clearProblem: () => svc.clearProblem('p1'),
      build: () => svc.build('p1'),
      planNeeded: () => svc.planNeeded(),
      planRefusal: () => svc.planRefusal(),
      planGate: () => svc.planGate('p1', { connecting: true }),
      onIndexed: () => svc.onIndexed('p1', { autoStart: true }),
      forget: () => svc.forget('p1'),
      delete: () => svc.delete('p1'),
    };
    expect(svc.status('p1').consent).toBeNull();
    for (const [name, call] of Object.entries(calls)) {
      try {
        await call();
      } catch {
        // A refusal is fine: only the agreement is checked.
      }
      await settled(svc);
      expect(svc.status('p1').consent, name).toBeNull();
      const s = new Store(dbPath);
      expect(s.meta.get('notes-consent'), `${name} left a record`).toBeUndefined();
      s.close();
    }
  });

  it('works with Gemini: consent is stored and the build runs', async () => {
    const { svc, state } = setup();
    state.provider = 'gemini';
    svc.grantConsent('p1');
    expect(svc.status('p1').consent).toEqual({ on: true });
    await svc.build('p1');
    await settled(svc);
    expect(svc.status('p1').last).toMatchObject({ reason: 'finished' });
  });

  it('a finished build leaves its figures in the project index', async () => {
    const { svc, state } = setup();
    svc.grantConsent('p1');
    const before = new Store(dbPath);
    before.meta.delete('build-run'); // the index file is shared by the tests in this file
    expect(readBuildRecord(before)).toBeNull();
    before.close();
    await svc.build('p1');
    await settled(svc);
    expect(svc.status('p1').last).toMatchObject({ reason: 'finished' });
    const s = new Store(dbPath);
    const rec = readBuildRecord(s);
    s.close();
    expect(rec).toMatchObject({ pages: svc.status('p1').last!.pages!.written });
    expect(rec!.endedAt).toBeGreaterThan(0);
    expect(rec!.msTotal).toBeGreaterThanOrEqual(rec!.msUntilReady);
    expect(typeof rec!.estimatedUsd).toBe('number');
    expect(state.provider).toBe('anthropic');
  });

  it('a record whose on flag is not a boolean is no agreement, and says so once in the log without its contents', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { svc } = setup();
      storeRecord({ on: 'yes', secretish: 'do-not-log' } as never);
      expect(svc.status('p1').consent).toBeNull();
      expect(svc.status('p1').consent).toBeNull();
      expect(warn.mock.calls).toEqual([['[notes] the consent record could not be read; it counts as no agreement']]);
    } finally {
      warn.mockRestore();
    }
  });

  it('a build that throws is logged with the error name only', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      let calls = 0;
      const { svc } = setup({
        isIndexing: () => {
          if (++calls === 2) throw new TypeError('boom /secret/path');
          return false;
        },
      });
      svc.grantConsent('p1');
      await svc.build('p1');
      await settled(svc);
      expect(svc.status('p1').last).toMatchObject({ reason: 'error', message: 'The build failed. Try again.' });
      expect(error).toHaveBeenCalledWith('[notes] build failed unexpectedly: TypeError');
    } finally {
      error.mockRestore();
    }
  });

  it('a refresh after indexing that throws is logged with the error name only', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { svc } = setup({
        project: () => {
          throw new TypeError('x');
        },
      });
      expect(svc.onIndexed('p1')).toBeNull();
      expect(error).toHaveBeenCalledWith('[notes] refresh after indexing failed: TypeError');
    } finally {
      error.mockRestore();
    }
  });

  it('only a stored record that says on and history counts as an agreement; anything narrower or unclear is none', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { svc } = setup();
      const cases: Array<[Record<string, unknown>, unknown]> = [
        [{ on: true, history: true }, { on: true }],
        [{ on: true, history: false }, null],
        [{ on: true }, null],
        [{ on: true, capUsd: 5 }, null],
        [{ on: false, history: false }, { on: false }],
      ];
      for (const [rec, want] of cases) {
        storeRecord(rec);
        expect(svc.status('p1').consent, JSON.stringify(rec)).toEqual(want);
        expect(svc.usable('p1'), JSON.stringify(rec)).toBe(false);
      }
    } finally {
      warn.mockRestore();
    }
  });

  it('a stored record that is off is read as it is, and nothing rewrites it', () => {
    const { svc } = setup();
    storeRecord({ on: false });
    expect(svc.status('p1').consent).toEqual({ on: false });
    expect(svc.status('p1').consent).toEqual({ on: false });
    expect('turnOff' in svc).toBe(false);
  });

  it('a damaged record is still no consent, and no hint', () => {
    const { svc } = setup();
    const s = new Store(dbPath);
    s.meta.set('notes-consent', '{"on":true,"capUsd":');
    s.close();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(svc.status('p1')).toMatchObject({ consent: null, staleNote: null });
      expect(warn).toHaveBeenCalledWith('[notes] the consent record could not be read; it counts as no agreement');
    } finally {
      warn.mockRestore();
    }
  });

  it('every page the build writes covers the history, so a page is never called out for lacking it', async () => {
    const { svc } = setup();
    svc.grantConsent('p1');
    const s = new Store(dbPath);
    new NoteTree(s).put({
      id: 'system',
      kind: 'system',
      title: 'T',
      text: 'Old.',
      links: [],
      related: [],
      status: 'ok',
      model: MODEL,
    });
    s.close();
    expect(svc.status('p1').staleNote).toBeNull();
  });

  it('stop ends a running build as cancelled and keeps the agreements and pages; a second build continues', async () => {
    const inner = fixtureRun();
    let pages = 0;
    let finished = 0;
    let reached!: () => void;
    const thirdPage = new Promise<void>((r) => (reached = r));
    // All three pages start at once (the default pool is four). The third hangs only once the first two are written,
    // so the stop keeps them.
    const run: NonNullable<NotesDeps['run']> = async (opts) => {
      if (opts.tools.submit_page && ++pages === 3) {
        while (finished < 2) await new Promise((r) => setTimeout(r, 5));
        reached();
        await new Promise<void>((_, reject) =>
          opts.signal?.addEventListener('abort', () =>
            reject(new DOMException('The agent run was aborted.', 'AbortError')),
          ),
        );
      }
      const out = await inner(opts);
      if (opts.tools.submit_page) finished++;
      return out;
    };
    const { svc } = setup({ run });
    svc.grantConsent('p1');
    await svc.build('p1');
    await thirdPage;
    const status = svc.stop('p1');
    expect(status.consent).toEqual({ on: true });
    await settled(svc);
    const after = svc.status('p1');
    expect(after.running).toBe(false);
    expect(after.last).toMatchObject({ reason: 'cancelled' });
    expect(after.last?.message).toMatch(/^Stopped\./);
    expect(after.consent).toEqual({ on: true });
    expect(after.notes.length).toBeGreaterThan(0);
    const kept = after.notes.map((n) => n.id).sort();
    await svc.build('p1');
    await settled(svc);
    const done = svc.status('p1');
    expect(done.last).toMatchObject({ reason: 'finished' });
    for (const id of kept) expect(done.notes.map((n) => n.id)).toContain(id);
  });

  /** A build that stops during the third page, after two pages are written, so the notes are partly written. */
  const stoppedAtThirdPage = async (): Promise<{ svc: NotesService; close: () => void }> => {
    const inner = fixtureRun();
    let pages = 0;
    let finished = 0;
    let reached!: () => void;
    const thirdPage = new Promise<void>((r) => (reached = r));
    const run: NonNullable<NotesDeps['run']> = async (opts) => {
      if (opts.tools.submit_page && ++pages === 3) {
        while (finished < 2) await new Promise((r) => setTimeout(r, 5));
        reached();
        await new Promise<void>((_, reject) =>
          opts.signal?.addEventListener('abort', () =>
            reject(new DOMException('The agent run was aborted.', 'AbortError')),
          ),
        );
      }
      const out = await inner(opts);
      if (opts.tools.submit_page) finished++;
      return out;
    };
    const first = setup({ run });
    first.svc.grantConsent('p1');
    await first.svc.build('p1');
    await thirdPage;
    first.svc.stop('p1');
    await settled(first.svc);
    return first;
  };

  it('a build that stopped is still shown as stopped by a service made afterwards', async () => {
    const first = await stoppedAtThirdPage();
    const before = first.svc.status('p1').last!;
    const { svc: restarted } = setup();
    const after = restarted.status('p1');
    expect(after.running).toBe(false);
    expect(after.last).toMatchObject({ reason: 'cancelled', message: before.message, pages: before.pages });
    expect(after.last!.spentUsd).toBeCloseTo(before.spentUsd, 10);
    expect(after.missing).toBeGreaterThan(0);
  });

  const readKeys = (): [string | null, string | null] => {
    const s = new Store(dbPath);
    const v: [string | null, string | null] = [s.meta.get('build-last') ?? null, s.meta.get('build-spent') ?? null];
    s.close();
    return v;
  };

  it('a new build clears the stop record of the earlier run at once, and keeps the stored spend', async () => {
    await stoppedAtThirdPage();
    expect(readKeys()[0]).not.toBeNull();
    // A run that never answers: the build is under way, and closing the app now would leave whatever is stored.
    const hang: NonNullable<NotesDeps['run']> = (opts) =>
      new Promise((_, reject) =>
        opts.signal?.addEventListener('abort', () =>
          reject(new DOMException('The agent run was aborted.', 'AbortError')),
        ),
      );
    const next = setup({ run: hang });
    await next.svc.build('p1');
    const [last, spent] = readKeys();
    expect(last).toBeNull();
    expect(spent).not.toBeNull();
    next.svc.stop('p1');
    await settled(next.svc);
  });

  it('a build that ends with nothing to do leaves no older stop record', async () => {
    const first = setup();
    first.svc.grantConsent('p1');
    await first.svc.build('p1');
    await settled(first.svc);
    expect(first.svc.status('p1').last).toMatchObject({ reason: 'finished' });
    const s = new Store(dbPath);
    s.meta.set('build-last', JSON.stringify({ reason: 'cancelled', message: 'Stopped.', spentUsd: 1, written: 1 }));
    s.close();
    const again = setup();
    await again.svc.build('p1');
    await settled(again.svc);
    expect(again.svc.status('p1').last?.reason).toBe('nothing-to-do');
    expect(readKeys()[0]).toBeNull();
    expect(setup().svc.status('p1').last).toBeNull();
  });

  it('a build that fails unexpectedly stores the whole spend of the preparation in its stop record, not 0', async () => {
    // The first look at meetingActive is the check before the build starts; the second is the build's own, outside everything that catches.
    let looks = 0;
    const failing = setup({
      meetingActive: () => {
        if (++looks === 2) throw new Error('boom');
        return false;
      },
    });
    failing.svc.grantConsent('p1');
    // An agreement clears the stored spend, so the figure of earlier unfinished runs is stored after it.
    const s = new Store(dbPath);
    s.meta.set('build-spent', '0.42');
    s.close();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await failing.svc.build('p1');
    await settled(failing.svc);
    expect(failing.svc.status('p1').last).toMatchObject({ reason: 'error' });
    const stored = new Store(dbPath);
    const rec = JSON.parse(stored.meta.get('build-last') ?? 'null') as { spentUsd: number } | null;
    stored.close();
    expect(rec?.spentUsd).toBeCloseTo(0.42, 10);
    vi.restoreAllMocks();
  });

  it('the record of a stop is cleared by a new agreement', async () => {
    await stoppedAtThirdPage();
    const [last, spent] = readKeys();
    expect(last).not.toBeNull();
    expect(spent).not.toBeNull();
    const second = setup();
    second.svc.grantConsent('p1');
    expect(readKeys()).toEqual([null, null]);
    expect(second.svc.status('p1').last).toBeNull();
  });

  it('the record of a stop is cleared by deleting the notes', async () => {
    const first = await stoppedAtThirdPage();
    first.svc.delete('p1');
    expect(readKeys()).toEqual([null, null]);
  });

  it('the record of a stop is cleared by a finished build', async () => {
    const first = await stoppedAtThirdPage();
    await first.svc.build('p1');
    await settled(first.svc);
    expect(first.svc.status('p1').last).toMatchObject({ reason: 'finished' });
    expect(readKeys()).toEqual([null, null]);
  });

  it('the spend of an unfinished run is carried into the next run and into the finished record', async () => {
    const first = await stoppedAtThirdPage();
    const stopped = first.svc.status('p1').last!.spentUsd;
    expect(stopped).toBeGreaterThan(0);
    const seen: number[] = [];
    const next = setup();
    await next.svc.build('p1');
    for (let i = 0; i < 200 && next.svc.status('p1').running; i++) {
      const sp = next.svc.status('p1').progress?.spentUsd;
      if (sp !== undefined) seen.push(sp);
      await new Promise((r) => setTimeout(r, 5));
    }
    const done = next.svc.status('p1').last!;
    expect(done.reason).toBe('finished');
    expect(seen.every((v) => v >= stopped - 1e-9)).toBe(true);
    expect(done.spentUsd).toBeGreaterThan(stopped);
    const s = new Store(dbPath);
    const rec = readBuildRecord(s);
    s.close();
    expect(rec!.estimatedUsd).toBeCloseTo(done.spentUsd, 10);
  });

  it('stop with nothing running changes nothing and refuses an unknown project', async () => {
    const { svc } = setup();
    svc.grantConsent('p1');
    const before = svc.status('p1');
    expect(svc.stop('p1')).toEqual(before);
    expect(svc.status('p1')).toEqual(before);
    expect(() => svc.stop('nope')).toThrow('Unknown project.');
  });

  it('grantConsent refuses an unknown project and an unindexed project', () => {
    const { svc } = setup();
    expect(() => svc.grantConsent('nope')).toThrow('Unknown project.');
    const none = setup({ openStore: () => null });
    expect(() => none.svc.grantConsent('p1')).toThrow(PREPARE_FIRST);
    expect(svc.status('p1').consent).toBeNull();
  });

  it('withdrawing consent stops a running build', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const run: NonNullable<NotesDeps['run']> = async (opts) => {
      await gate;
      const sub = opts.tools.submit_note;
      const out = await sub.execute(
        sub.inputSchema.parse({ kind: 'system', id: 'system', title: 'A', text: overview, related: ['queue'] }),
        { signal: opts.signal },
      );
      opts.onStep?.({ stepNumber: 0, text: '', toolCalls: [{ toolName: 'x', input: {} }], usage });
      return { text: JSON.stringify(out), toolCalls: [], usage, stoppedAtStepLimit: false };
    };
    const { svc } = setup({ run });
    svc.grantConsent('p1');
    await svc.build('p1');
    expect(svc.status('p1').running).toBe(true);
    storeRecord({ on: false, provider: 'anthropic' }); // the job reads the record before every step
    release();
    await settled(svc);
    expect(svc.status('p1').last?.reason).toBe('consent');
    expect(svc.status('p1').notes).toHaveLength(0);
  });

  it('status().progress holds the stage rows, ready and priced', async () => {
    let seen: NonNullable<ReturnType<NotesService['status']>['progress']> | null = null;
    const inner = goodRun;
    const holder: { svc?: NotesService } = {};
    const run: NonNullable<NotesDeps['run']> = async (opts) => {
      seen ??= holder.svc!.status('p1').progress;
      return inner(opts);
    };
    const { svc } = setup({ run });
    holder.svc = svc;
    svc.grantConsent('p1');
    await svc.build('p1');
    await settled(svc);
    expect(seen).not.toBeNull();
    expect(Array.isArray(seen!.rows)).toBe(true);
    expect(typeof seen!.ready).toBe('boolean');
    expect(seen!.priced).toBe(true);
    expect(seen!.estimated).toBe(true);
  });

  it('is not part of settings: no patch key, no default, no stored key', () => {
    for (const key of ['notes', 'notesConsent', 'consent', 'projectNotes', 'notesCap', 'capUsd']) {
      expect(settingsPatchSchema.safeParse({ [key]: { on: true } }).success, key).toBe(false);
      expect(settingsPatchSchema.safeParse({ llm: { [key]: true } }).success, key).toBe(false);
    }
    expect(JSON.stringify(DEFAULT_SETTINGS)).not.toMatch(/consent|notes|capUsd/i);
    expect(
      JSON.stringify(sanitizeStoredSettings({ notes: { on: true }, notesConsent: true, llm: { capUsd: 3 } })),
    ).not.toMatch(/notes|consent|capUsd/i);
  });
});

describe('the agreement does not name a provider', () => {
  const calls = (): { run: ReturnType<typeof vi.fn>; fn: NonNullable<NotesDeps['run']> } => {
    const run = vi.fn<NonNullable<NotesDeps['run']>>(async (opts) => goodRun(opts));
    return { run, fn: run };
  };
  const stored = (): Record<string, unknown> => {
    const s = new Store(dbPath);
    try {
      return JSON.parse(s.meta.get('notes-consent') ?? '{}') as Record<string, unknown>;
    } finally {
      s.close();
    }
  };
  it('grantConsent stores only that the user agreed and that the history is covered, whatever the provider', () => {
    const { svc, state } = setup();
    svc.grantConsent('p1');
    expect(stored()).toEqual({ on: true, history: true });
    state.provider = 'openai-compatible';
    svc.grantConsent('p1');
    expect(stored()).toEqual({ on: true, history: true });
  });

  it('a change of provider does not block: status is not blocked and build calls the new provider', async () => {
    const { run, fn } = calls();
    const { svc, state } = setup({ run: fn });
    svc.grantConsent('p1');
    state.provider = 'gemini';
    expect(svc.status('p1').blocked).toBeNull();
    await svc.build('p1');
    await settled(svc);
    expect(run).toHaveBeenCalled();
  });

  it('a build never rewrites the record', async () => {
    const { svc } = setup();
    const s = new Store(dbPath);
    s.meta.set('notes-consent', JSON.stringify({ on: true, history: true }));
    s.close();
    expect(svc.status('p1').blocked).toBeNull();
    await svc.build('p1');
    await settled(svc);
    expect(stored()).toEqual({ on: true, history: true });
  });

  it('blockedForGrant still reports a missing key', () => {
    const { svc, state } = setup();
    svc.grantConsent('p1');
    state.provider = 'gemini';
    expect(svc.blockedForGrant('p1')).toBeNull();
    state.key = null;
    expect(svc.blockedForGrant('p1')).toMatch(/^Add an API key/);
  });

  it('blockedForGrant refuses while a build of the project is still running (for example winding down after Stop)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { svc } = setup({
      run: async () => {
        await gate;
        return { text: '', toolCalls: [], usage, stoppedAtStepLimit: false };
      },
    });
    expect(svc.blockedForGrant('p1')).toBeNull();
    svc.grantConsent('p1');
    await svc.build('p1');
    svc.stop('p1'); // the job is told to stop but is still running until its step returns
    expect(svc.status('p1').running).toBe(true);
    expect(svc.blockedForGrant('p1')).toBe(BUILD_RUNNING);
    release();
    await settled(svc);
    expect(svc.blockedForGrant('p1')).toBeNull();
  });

  it('prepare with build true writes no consent and reports that sentence while a build is still running', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { svc } = setup({
      run: async () => {
        await gate;
        return { text: '', toolCalls: [], usage, stoppedAtStepLimit: false };
      },
    });
    svc.grantConsent('p1');
    await svc.build('p1');
    storeRecord({ on: false, provider: 'anthropic' });
    const reported: string[] = [];
    const grant = vi.fn((id: string) => svc.grantConsent(id));
    const build = vi.fn((id: string) => svc.build(id));
    const connect = new ProjectConnect({
      knows: () => true,
      folderExists: () => true,
      blockedReason: (id) => svc.blockedForGrant(id),
      index: async () => undefined,
      grantConsent: grant,
      build,
      onIndexed: () => undefined,
      report: (_id, message) => void reported.push(message),
      clearProblem: () => undefined,
    });
    await connect.prepare(
      'p1',
      () => undefined,
      () => true,
    );
    await connect.whenIdle();
    expect(reported).toEqual([BUILD_RUNNING]);
    expect(grant).not.toHaveBeenCalled();
    expect(build).not.toHaveBeenCalled();
    expect(stored()).toMatchObject({ on: false });
    release();
    await settled(svc);
  });

  it('the automatic rewrite after a re-index uses the provider configured now', async () => {
    const { run, fn } = calls();
    const { svc, state } = setup({ run: fn });
    await seedChanged();
    state.provider = 'gemini';
    svc.onIndexed('p1', { autoStart: true });
    expect(svc.status('p1').running).toBe(true);
    await settled(svc);
    expect(run).toHaveBeenCalled();
  });

  it('catch up under a changed provider starts a build and is not blocked', async () => {
    const { run, fn } = calls();
    const { svc, state } = setup({ run: fn });
    await seedChanged();
    state.provider = 'gemini';
    const catchUp = new CatchUp({
      knows: () => true,
      building: (id) => svc.status(id).running,
      index: async () => undefined,
      onIndexed: (id, opts) => svc.onIndexed(id, opts),
      status: (id) => svc.status(id),
      build: (id) => svc.build(id),
      clearProblem: () => undefined,
    });
    const r = await catchUp.run('p1', () => undefined);
    expect(r).toMatchObject({ blocked: null });
    await settled(svc);
    expect(run).toHaveBeenCalled();
  });

  it('the automatic rewrite starts under the same provider (control)', async () => {
    const { run, fn } = calls();
    const { svc } = setup({ run: fn });
    await seedChanged();
    svc.onIndexed('p1', { autoStart: true });
    await settled(svc);
    expect(run).toHaveBeenCalled();
  });

  /** Finished notes with consent for anthropic (or the given record), and a deleted file its pages link in the change log. */
  async function seedChanged(consent: Record<string, unknown> = { on: true, provider: 'anthropic' }): Promise<void> {
    const s = new Store(dbPath);
    try {
      const r = await buildNotes({
        store: s,
        projectName: 'example',
        llm: () => ({ provider: 'anthropic', model: MODEL, apiKey: 'k-test', pricing: 'known' }),
        currentProvider: () => 'anthropic',
        consent: () => ({ on: true }),
        isIndexing: () => false,
        meetingActive: () => false,
        run: fixtureRun(),
      });
      expect(r.reason).toBe('finished');
      s.meta.delete('changes-baseline');
      rawSql(s, 'DELETE FROM file_changes').run();
      rawSql(s, 'DELETE FROM meta WHERE key = ?').run('notes-stale-because');
      s.meta.set('notes-consent', JSON.stringify({ history: true, ...consent }));
      rawSql(s, 'INSERT OR REPLACE INTO file_changes (rel, change, at) VALUES (?, ?, 1)').run(FN, 'deleted');
    } finally {
      s.close();
    }
  }
});
