import { describe, expect, it, vi } from 'vitest';
import {
  cardView,
  HISTORY_UNREAD_LINE,
  liveText,
  type CardView,
  catchUpLine,
  catchUpTick,
  factsLine,
  FIX_ACTION,
  homeKeyBanner,
  needsBannerLine,
  needsCardLine,
  KEY_NEEDED_LINE,
  MODEL_NEEDED_LINE,
  stopButton,
  stopCall,
} from '../../../../src/renderer/app/home/project-card';
import type { CatchUpResult, NotesStatus, ProjectInfo } from '../../../../src/shared/types';
import { homeNote, homeProject, localNoon, notesStatus } from '../../../helpers/home-fixtures';

const project = homeProject;
const at = localNoon;
const note = homeNote;
const status = notesStatus;
const NOW = 1_000_000_000_000;

const keys = (v: CardView): string[] => v.progress?.rows.map((r) => `${r.key}:${r.state}`) ?? [];

describe('the actions each project state offers, and whether they are enabled', () => {
  const noKey = (over: Partial<NotesStatus> = {}): NotesStatus =>
    status({ needsKey: true, needs: 'key', blocked: 'Add an API key first.', ...over });
  const stoppedLast = { reason: 'provider', message: 'The AI provider changed.', spentUsd: 1, written: 1 };

  // start: what the Start meeting button does ('none' = not offered); fix: the one fix button and whether it is disabled.
  const cases: Array<{
    name: string;
    view: CardView;
    cardStatus: CardView['status'];
    stop: CardView['stop'];
    start: 'start' | 'none';
    startDisabled: boolean;
    ask: boolean;
    askDisabled: boolean;
    fix: { kind: string; disabled: boolean } | null;
  }> = [
    {
      name: 'not read',
      view: cardView(
        project({ indexed: false, hasIndexFile: false, summary: null }),
        status({ notes: [], consent: null }),
        null,
      ),
      cardStatus: 'not-read',
      stop: null,
      start: 'none',
      startDisabled: false,
      ask: false,
      askDisabled: false,
      fix: { kind: 'read', disabled: false },
    },
    {
      name: 'not prepared',
      view: cardView(project(), status({ notes: [], consent: null }), null),
      cardStatus: 'not-prepared',
      stop: null,
      start: 'none',
      startDisabled: false,
      ask: false,
      askDisabled: false,
      fix: { kind: 'prepare', disabled: false },
    },
    {
      name: 'preparing',
      view: cardView(project(), status({ running: true, notes: [], progress: null }), null, false, NOW),
      cardStatus: 'preparing',
      stop: 'build',
      start: 'none',
      startDisabled: true,
      ask: false,
      askDisabled: false,
      fix: null,
    },
    {
      name: 'ready',
      view: cardView(project(), status(), null),
      cardStatus: 'ready',
      stop: null,
      start: 'start',
      startDisabled: false,
      ask: true,
      askDisabled: false,
      fix: { kind: 'catch-up', disabled: false },
    },
    {
      name: 'out of date, catch-up available',
      view: cardView(project(), status({ notes: [note({ status: 'stale' })] }), null),
      cardStatus: 'out-of-date',
      stop: null,
      start: 'start',
      startDisabled: false,
      ask: true,
      askDisabled: false,
      fix: { kind: 'catch-up', disabled: false },
    },
    {
      name: 'stopped',
      view: cardView(project(), status({ last: stoppedLast }), null),
      cardStatus: 'stopped',
      stop: null,
      start: 'start',
      startDisabled: false,
      ask: true,
      askDisabled: false,
      fix: { kind: 'continue', disabled: false },
    },
    {
      name: 'needs a key',
      view: cardView(project(), noKey(), null),
      cardStatus: 'ready',
      stop: null,
      start: 'start',
      startDisabled: true,
      ask: true,
      askDisabled: true,
      fix: { kind: 'catch-up', disabled: true },
    },
    {
      name: 'needs a model',
      view: cardView(project(), noKey({ needs: 'model', keyProvider: 'Ollama' }), null),
      cardStatus: 'ready',
      stop: null,
      start: 'start',
      startDisabled: true,
      ask: true,
      askDisabled: true,
      fix: { kind: 'catch-up', disabled: true },
    },
    {
      name: 'needs a key, project not active',
      view: cardView(project({ active: false }), noKey(), null),
      cardStatus: 'ready',
      stop: null,
      start: 'start',
      startDisabled: true,
      ask: true,
      askDisabled: true,
      fix: { kind: 'catch-up', disabled: true },
    },
    {
      name: 'needs a model, project not active',
      view: cardView(project({ active: false }), noKey({ needs: 'model', keyProvider: 'Ollama' }), null),
      cardStatus: 'ready',
      stop: null,
      start: 'start',
      startDisabled: true,
      ask: true,
      askDisabled: true,
      fix: { kind: 'catch-up', disabled: true },
    },
  ];

  it.each(cases)('$name', ({ view, cardStatus, stop, start, startDisabled, ask, askDisabled, fix }) => {
    expect(view.status).toBe(cardStatus);
    expect(view.stop).toBe(stop);
    expect(view.background).toBeNull();
    if (cardStatus !== 'preparing') expect(view.progress).toBeNull();
    expect(view.start).toBe(start);
    expect(view.startDisabled).toBe(startDisabled);
    expect(view.ask).toBe(ask);
    expect(view.askDisabled).toBe(askDisabled);
    if (fix === null) expect(view.fix).toBeNull();
    else expect(view.fix).toMatchObject(fix);
  });
});

describe('cardView, rule by rule', () => {
  it('a folder that is gone: nothing to start or fix, the menu offers remove', () => {
    const v = cardView(project({ folderExists: false }), status(), null);
    expect(v).toMatchObject({ status: 'folder-missing', start: 'none', fix: null, ask: false });
    expect(v.menu).toEqual({ whatWasRead: false, remove: true });
  });

  it('reading: one running row with the counts, the existing Stop, start disabled, no fix', () => {
    const p = project({ indexing: true });
    const v = cardView(p, status(), { projectId: 'p1', phase: 'code', done: 3, total: 10 }, false, NOW);
    expect(v).toMatchObject({ status: 'reading', stop: 'index', startDisabled: true, fix: null, background: null });
    expect(keys(v)).toEqual(['index:running']);
    expect(v.progress?.rows[0].detail).toMatch(/\b3\b.*\b10\b/);
    expect(cardView(p, null, null, false, NOW).progress?.rows[0]).toMatchObject({ key: 'index', state: 'running' });
  });

  it('reading before a build: the four build rows wait under it, only when the event says a build follows', () => {
    const p = project({ indexing: true });
    const v = cardView(p, null, { projectId: 'p1', phase: 'git', thenBuild: true }, false, NOW);
    expect(keys(v)).toEqual(['index:running', 'map:waiting', 'decisions:waiting', 'pages:waiting', 'files:waiting']);
    expect(v.stop).toBe('index');
    expect(cardView(p, null, { projectId: 'p1', phase: 'git' }, false, NOW).progress?.rows).toHaveLength(1);
  });

  it('notes not known yet: loading and nothing else', () => {
    expect(cardView(project(), null, null)).toMatchObject({
      status: 'loading',
      start: 'none',
      fix: null,
      ask: false,
      stop: null,
      progress: null,
      background: null,
    });
  });

  it('preparing: the rows main reported, start disabled, no fix, Stop ends the build, no dollar figure', () => {
    const rows = [
      { name: 'map' as const, state: 'done' as const, ms: 50_000, topics: 12 },
      { name: 'decisions' as const, state: 'running' as const, startedAt: NOW - 10_000, done: 3, total: 40 },
    ];
    const v = cardView(
      project(),
      status({ running: true, progress: { written: 0, planned: 0, steps: 1, spentUsd: 0.2, priced: true, rows } }),
      null,
      false,
      NOW,
    );
    expect(v).toMatchObject({
      status: 'preparing',
      startDisabled: true,
      fix: null,
      stop: 'build',
      background: null,
      ask: false,
    });
    expect(keys(v)).toEqual(['index:done', 'map:done', 'decisions:running']);
    expect(JSON.stringify(v)).not.toContain('$');
  });

  it('preparing with nothing reported yet: the four build rows wait', () => {
    const v = cardView(project(), status({ running: true, progress: null }), null, false, NOW);
    expect(keys(v)).toEqual(['index:done', 'map:waiting', 'decisions:waiting', 'pages:waiting', 'files:waiting']);
    expect(v.stop).toBe('build');
  });

  it('ready and still running: Start meeting and Ask, no fix, one quiet line with the counts, Stop ends the build', () => {
    const rows = [
      { name: 'files' as const, state: 'done' as const, ms: 40_000 },
      { name: 'history' as const, state: 'running' as const, startedAt: NOW, done: 3, total: 8 },
    ];
    const v = cardView(
      project(),
      status({
        running: true,
        progress: { written: 9, planned: 9, steps: 1, spentUsd: 1, ready: true, priced: true, estimated: true, rows },
      }),
      null,
      false,
      NOW,
    );
    expect(v).toMatchObject({
      status: 'ready',
      start: 'start',
      startDisabled: false,
      ask: true,
      fix: null,
      progress: null,
      stop: 'build',
    });
    expect(v.background).toContain('3 of 8');
    expect(
      cardView(
        project({ active: false }),
        status({ running: true, progress: { written: 9, planned: 9, steps: 1, spentUsd: 1, ready: true } }),
        null,
        false,
        NOW,
      ),
    ).toMatchObject({ start: 'start' });
  });

  it('a build that stopped in the middle of a stage draws no rows and no Stop', () => {
    const rows = [{ name: 'pages' as const, state: 'running' as const, startedAt: NOW - 5000, done: 2, total: 9 }];
    const v = cardView(
      project(),
      status({
        running: false,
        progress: { written: 2, planned: 9, steps: 1, spentUsd: 1, rows },
        last: { reason: 'provider', message: 'The AI provider changed.', spentUsd: 1, written: 2 },
      }),
      null,
      false,
      NOW,
    );
    expect(v).toMatchObject({ status: 'stopped', progress: null, background: null, stop: null });
  });

  it('no finished index: not read, with the read fix; a half-read index is still not read', () => {
    const none = cardView(
      project({ indexed: false, hasIndexFile: false, summary: null }),
      status({ notes: [], consent: null }),
      null,
    );
    expect(none).toMatchObject({ status: 'not-read', start: 'none', ask: false });
    expect(none.fix).toMatchObject({ kind: 'read', disabled: false });
    const half = cardView(
      project({ indexed: false, hasIndexFile: true, summary: null }),
      status({ notes: [], consent: null }),
      null,
    );
    expect(half).toMatchObject({ status: 'not-read', start: 'none' });
    expect(half.statusText).not.toBe(none.statusText);
    expect(half.menu.remove).toBe(true);
  });

  it('pages but no agreement on record: read, not prepared, no question or meeting, menu holds read and remove', () => {
    for (const consent of [{ on: false }, null]) {
      const v = cardView(project(), status({ consent }), null);
      expect(v).toMatchObject({ status: 'not-prepared', ask: false, start: 'none' });
      expect(v.facts).toContain('412');
      expect(v.fix).toMatchObject({ kind: 'prepare', disabled: false });
      expect(FIX_ACTION.prepare).toBe('sheet');
      expect(v.menu).toEqual({ whatWasRead: true, remove: true });
    }
  });

  it('consent on but no notes and no stop reason: not prepared, no question or meeting, blocked build disables the fix', () => {
    const v = cardView(project(), status({ notes: [] }), null);
    expect(v).toMatchObject({ status: 'not-prepared', start: 'none', ask: false });
    expect(v.fix).toMatchObject({ kind: 'continue', disabled: false });
    expect(
      cardView(project(), status({ notes: [], blocked: 'Add an API key for Anthropic first.' }), null).fix?.disabled,
    ).toBe(true);
  });

  it('no input with zero notes ever yields Ready', () => {
    const consents = [null, { on: true }, { on: false }];
    const lasts = [
      null,
      ...['finished', 'nothing-to-do', 'provider', 'error', 'not-started'].map((reason) => ({
        reason,
        message: 'm',
        spentUsd: 0,
        written: 0,
      })),
    ];
    for (const consent of consents) {
      for (const last of lasts) {
        for (const running of [false, true]) {
          for (const p of [
            project(),
            project({ active: false }),
            project({ summary: null }),
            project({ indexed: false }),
            project({ indexing: true }),
            project({ folderExists: false }),
          ]) {
            const v = cardView(p, status({ notes: [], consent, last, running }), null);
            expect(v.status, JSON.stringify({ consent, last, running })).not.toBe('ready');
          }
        }
      }
    }
  });

  it('a build that stopped: the sentence main wrote under the facts, and the continue fix', () => {
    const sentence = 'The AI provider changed. 12 of 20 topics have a page.';
    const v = cardView(
      project(),
      status({ last: { reason: 'provider', message: sentence, spentUsd: 5, written: 3 } }),
      null,
    );
    expect(v).toMatchObject({ status: 'stopped', stoppedLine: { text: sentence, error: false } });
    expect(v.fix).toMatchObject({ kind: 'continue', disabled: false });
    expect(FIX_ACTION.continue).toBe('build'); // it builds without the sheet
    // The user stopped it: it is stopped, and there is no line.
    expect(
      cardView(
        project(),
        status({ last: { reason: 'cancelled', message: 'Stopped.', spentUsd: 5, written: 3 } }),
        null,
      ),
    ).toMatchObject({ status: 'stopped', stoppedLine: null });
    expect(
      cardView(project(), status({ last: { reason: 'cancelled', message: '', spentUsd: 5, written: 3 } }), null),
    ).toMatchObject({ status: 'stopped', stoppedLine: null });
    for (const reason of ['finished', 'nothing-to-do']) {
      const ok = cardView(project(), status({ last: { reason, message: 'm', spentUsd: 0, written: 0 } }), null);
      expect(ok.status).toBe('ready');
      expect(ok.stoppedLine).toBeNull();
    }
    expect(cardView(project(), status(), null).stoppedLine).toBeNull();
  });

  it('the line under a stopped card is an error for what went wrong or is missing, plain text for a limit or choice', () => {
    const line = (reason: string): CardView['stoppedLine'] =>
      cardView(project(), status({ last: { reason, message: 'A sentence.', spentUsd: 0, written: 0 } }), null)
        .stoppedLine;
    for (const reason of ['error', 'key', 'no-tools', 'no-model', 'not-indexed', 'not-started', 'consent'])
      expect(line(reason), reason).toEqual({ text: 'A sentence.', error: true });
    for (const reason of ['meeting', 'provider', 'indexing'])
      expect(line(reason), reason).toEqual({ text: 'A sentence.', error: false });
    // The reason code decides, not the words: an error code with words that sound like a limit is still an error.
    expect(
      cardView(
        project(),
        status({ last: { reason: 'error', message: 'The AI provider changed.', spentUsd: 0, written: 0 } }),
        null,
      ).stoppedLine?.error,
    ).toBe(true);
    expect(
      cardView(
        project(),
        status({ last: { reason: 'provider', message: 'The build failed. Try again.', spentUsd: 0, written: 0 } }),
        null,
      ).stoppedLine?.error,
    ).toBe(false);
  });

  it('a stopped card with no key drops the stale line, as it drops the blocked sentence', () => {
    const v = cardView(
      project(),
      status({
        needsKey: true,
        needs: 'key',
        last: { reason: 'key', message: 'The API key changed or is missing.', spentUsd: 0, written: 0 },
      }),
      null,
    );
    expect(v).toMatchObject({ status: 'stopped', stoppedLine: null, keyMissing: 'Anthropic (Claude)' });
  });

  it('the live text carries the status word and then the line', () => {
    const v = cardView(
      project(),
      status({ last: { reason: 'provider', message: 'The AI provider changed.', spentUsd: 0, written: 0 } }),
      null,
    );
    const text = liveText(v, null);
    expect(text).toContain(v.statusText);
    expect(text).toContain('The AI provider changed.');
    expect(text.indexOf(v.statusText)).toBeLessThan(text.indexOf('The AI provider changed.'));
  });

  it('a stale note: out of date with the catch-up fix, also when pages are missing too', () => {
    const stale = cardView(project(), status({ notes: [note({ status: 'stale' })] }), null);
    expect(stale.status).toBe('out-of-date');
    expect(stale.fix).toMatchObject({ kind: 'catch-up', disabled: false });
    expect(cardView(project(), status({ missing: 2, notes: [note({ status: 'stale' })] }), null).status).toBe(
      'out-of-date',
    );
  });

  it('pages missing with no stale page and no stop record: not finished with the continue fix, Ask still offered', () => {
    const v = cardView(project(), status({ missing: 2 }), null);
    expect(v).toMatchObject({ status: 'not-finished', ask: true });
    expect(v.fix).toMatchObject({ kind: 'continue', disabled: false });
  });

  it('history left unread with no stop record: the line and its button, no reason, Start meeting and Ask usable', () => {
    const v = cardView(project(), status({ pendingHistory: 12 }), null);
    expect(v).toMatchObject({ statusText: 'Ready', start: 'start', startDisabled: false, ask: true });
    expect(v.fix).toMatchObject({ label: 'Read the rest', disabled: false });
    expect(v.stoppedLine).toEqual({ text: HISTORY_UNREAD_LINE, error: false });
    expect(cardView(project(), status({ pendingHistory: 0 }), null).fix?.label).not.toBe('Read the rest');
  });

  it('a stored stop record after a restart shows stopped, not out of date or not finished', () => {
    const v = cardView(
      project(),
      status({
        missing: 2,
        last: {
          reason: 'error',
          message: 'The connection dropped. 3 of 5 topics have a page.',
          spentUsd: 0,
          written: 0,
        },
      }),
      null,
    );
    expect(v.status).toBe('stopped');
  });

  it('a blocked build disables the fix and carries the sentence', () => {
    const blocked = 'Add an API key for Anthropic first.';
    for (const n of [
      status({ blocked }),
      status({ blocked, consent: null, notes: [] }),
      status({ blocked, consent: { on: false } }),
    ]) {
      const v = cardView(project(), n, null);
      expect(v.fix?.disabled).toBe(true);
      expect(v.blocked).toBe(blocked);
    }
    const stopped = cardView(
      project(),
      status({ blocked, last: { reason: 'provider', message: 'm', spentUsd: 0, written: 0 } }),
      null,
    );
    expect(stopped.fix).toMatchObject({ kind: 'continue', disabled: true });
  });

  it('Start meeting is offered on every project with usable notes, none without; reading and preparing disable it', () => {
    for (const active of [true, false]) {
      expect(cardView(project({ active }), status(), null)).toMatchObject({ start: 'start', startDisabled: false });
      expect(cardView(project({ active }), status({ consent: null, notes: [] }), null)).toMatchObject({
        start: 'none',
        ask: false,
      });
    }
    // A later run over a project that already has notes keeps the button, disabled.
    expect(cardView(project({ indexing: true, active: false }), status(), null)).toMatchObject({
      start: 'start',
      startDisabled: true,
    });
    expect(cardView(project({ active: false }), status({ running: true }), null)).toMatchObject({
      start: 'start',
      startDisabled: true,
    });
    expect(
      cardView(project({ active: false, indexed: false, summary: null }), status({ notes: [], consent: null }), null)
        .start,
    ).toBe('none');
  });

  describe('no usable answers key', () => {
    const noKey = (over: Partial<NotesStatus> = {}): NotesStatus =>
      status({
        needsKey: true,
        needs: 'key',
        keyProvider: 'Anthropic (Claude)',
        blocked: 'Add an API key for Anthropic (Claude) first.',
        ...over,
      });
    it('covers every fix: read, prepare, continue and catch up', () => {
      const cases: Array<[ProjectInfo, NotesStatus, string]> = [
        [project({ indexed: false, hasIndexFile: false, summary: null }), noKey({ notes: [], consent: null }), 'read'],
        [project(), noKey({ consent: null }), 'prepare'],
        [project(), noKey({ last: { reason: 'provider', message: 'm', spentUsd: 1, written: 1 } }), 'continue'],
        [project(), noKey({ notes: [note({ status: 'stale' })] }), 'catch-up'],
      ];
      for (const [p, n, kind] of cases) {
        const v = cardView(p, n, null);
        expect(v.fix, kind).toMatchObject({ kind, disabled: true });
        expect(v.keyMissing, kind).toBe('Anthropic (Claude)');
        expect(v.blocked, kind).toBeNull();
      }
    });
    it('leaves the menu items that need no key enabled', () => {
      expect(cardView(project(), noKey(), null).menu).toEqual({ whatWasRead: true, remove: true });
    });
    it('is not the case when a key is usable, and shows nothing where there is nothing to disable', () => {
      const ok = cardView(project(), status(), null);
      expect(ok).toMatchObject({ keyMissing: null, askDisabled: false });
      expect(ok.fix?.disabled).toBe(false);
      expect(cardView(project({ folderExists: false }), noKey(), null).keyMissing).toBeNull();
      expect(cardView(project(), null, null).keyMissing).toBeNull();
      expect(cardView(project(), null, null, true).keyMissing).toBeNull();
    });
    it('a stored did-not-start reason is not shown while the key line shows, and comes back with a key', () => {
      const last = { reason: 'not-started', message: 'Reading the project did not start.', spentUsd: 0, written: 0 };
      expect(cardView(project(), noKey({ consent: null, notes: [], last }), null).reason).toBeNull();
      expect(cardView(project(), status({ consent: null, notes: [], last }), null).reason).toBe(
        'Reading the project did not start.',
      );
    });
    it('the card names what is missing in short, and the banner names the provider once for all projects', () => {
      expect(needsCardLine('key')).toBe(KEY_NEEDED_LINE);
      expect(needsCardLine('model')).toBe(MODEL_NEEDED_LINE);
      expect(KEY_NEEDED_LINE).not.toBe(MODEL_NEEDED_LINE);
      expect(needsBannerLine('key', 'Anthropic (Claude)')).toContain('Anthropic (Claude)');
      expect(needsBannerLine('model', 'Ollama')).toContain('Ollama');
      expect(needsBannerLine('key', 'Ollama')).not.toBe(needsBannerLine('model', 'Ollama'));
    });
    it('a missing model reaches the card view as what is missing, with the provider', () => {
      const v = cardView(
        project(),
        noKey({ needs: 'model', keyProvider: 'Ollama', blocked: 'Choose a model for Ollama first.' }),
        null,
      );
      expect(v).toMatchObject({
        keyMissing: 'Ollama',
        keyNeeds: 'model',
        startDisabled: true,
        askDisabled: true,
        blocked: null,
      });
      expect(cardView(project(), noKey(), null).keyNeeds).toBe('key');
      expect(cardView(project(), status(), null).keyNeeds).toBeNull();
    });
    it('a build in the middle keeps its Stop and its rows, with the key line beside them', () => {
      const v = cardView(project(), noKey({ running: true, blocked: null }), null, false, NOW);
      expect(v).toMatchObject({
        status: 'preparing',
        stop: 'build',
        keyMissing: 'Anthropic (Claude)',
        startDisabled: true,
      });
    });
  });

  it('a status that failed to load three polls in a row: unavailable, one sentence, the menu stays', () => {
    const v = cardView(project(), null, null, true);
    expect(v).toMatchObject({ status: 'unavailable', start: 'none', fix: null, ask: false });
    expect(v.blocked).toBeTruthy();
    expect(v.menu.remove).toBe(true);
    expect(cardView(project(), null, null, false).status).toBe('loading');
    expect(cardView(project({ indexing: true }), null, null, true).status).toBe('reading');
    expect(cardView(project({ folderExists: false }), null, null, true).status).toBe('folder-missing');
  });

  it('the project can always be removed from the menu', () => {
    for (const v of [
      cardView(project({ folderExists: false }), null, null),
      cardView(project({ indexing: true }), null, null),
      cardView(project(), null, null),
      cardView(project(), status(), null),
    ]) {
      expect(v.menu.remove).toBe(true);
    }
  });
});

describe('homeKeyBanner', () => {
  const noKey = (provider = 'Anthropic (Claude)'): NotesStatus =>
    status({ needsKey: true, needs: 'key', keyProvider: provider });
  it('names the provider when any loaded status says no usable key, from whichever project loaded first', () => {
    expect(homeKeyBanner([noKey()])).toEqual({ needs: 'key', provider: 'Anthropic (Claude)' });
    expect(homeKeyBanner([null, noKey('Gemini'), noKey('Gemini')])).toEqual({ needs: 'key', provider: 'Gemini' });
    expect(homeKeyBanner([status({ needsKey: true, needs: 'model', keyProvider: 'Ollama' })])).toEqual({
      needs: 'model',
      provider: 'Ollama',
    });
  });
  it('is null with a usable key, with nothing loaded, and with no projects', () => {
    expect(homeKeyBanner([status(), status()])).toBeNull();
    expect(homeKeyBanner([null, null])).toBeNull();
    expect(homeKeyBanner([])).toBeNull();
  });
});

describe('factsLine', () => {
  const now = new Date(2026, 10, 14, 9);
  it('counts topics (feature notes) and not other notes, from the files read, and dates the newest page', () => {
    const notes = [
      note({ id: 'a', kind: 'feature', updatedAt: at(2026, 11, 2) }),
      note({ id: 'b', kind: 'feature', updatedAt: at(2026, 11, 13) }),
      note({ id: 'd', kind: 'system', updatedAt: at(2026, 11, 1) }),
      // The settings page is stored as a page of its own, and is not a feature of the project.
      note({ id: 'settings', kind: 'feature', updatedAt: at(2026, 11, 1) }),
    ];
    const line = factsLine(project(), status({ notes }), now)!;
    expect(line).toMatch(/^2 .*\b412\b/);
    expect(line).toContain('13');
    expect(line).not.toContain('2026');
  });
  it('adds the year when it is not the current one', () => {
    expect(factsLine(project(), status({ notes: [note({ updatedAt: at(2025, 9, 3) })] }), now)).toContain('2025');
  });
  it('pages with no agreement on record claim no project notes: the same line as a project with no pages', () => {
    const noPages = factsLine(project(), status({ notes: [] }), now);
    expect(noPages).toContain('412');
    expect(factsLine(project(), status({ consent: { on: false } }), now)).toBe(noPages);
    expect(factsLine(project(), status({ consent: null }), now)).toBe(noPages);
    expect(factsLine(project({ summary: null }), status({ consent: null }), now)).toBeNull();
  });
  it('without a summary says nothing', () => {
    expect(factsLine(project({ summary: null, indexed: false }), status({ notes: [] }), now)).toBeNull();
    expect(factsLine(project({ summary: null }), null, now)).toBeNull();
  });
  it('a card with pages shows a facts line that dates the project notes', () => {
    const facts = cardView(project(), status({ notes: [note({ updatedAt: at(2026, 11, 13) })] }), null).facts!;
    expect(facts).toContain('412');
    expect(facts).toContain('13');
  });
});

describe('catchUpLine', () => {
  const r = (over: Partial<CatchUpResult> = {}): CatchUpResult => ({
    changedFiles: 0,
    stalePages: 0,
    started: false,
    off: false,
    blocked: null,
    ...over,
  });
  const done = (written: number, reason = 'finished'): NotesStatus =>
    status({ last: { reason, message: 'x', spentUsd: 1, written } });

  it('gives nothing without a result', () => {
    expect(catchUpLine(null, status(), '13 Nov')).toBeNull();
  });
  it('a stopped read gives no line and no tick', () => {
    expect(catchUpLine(r({ cancelled: true }), status(), '13 Nov')).toBeNull();
    expect(catchUpTick(r({ cancelled: true }), status())).toBe(false);
  });
  it('nothing read, nothing stale: a line that carries the build date when there is one', () => {
    expect(catchUpLine(r(), status(), '13 Nov')).toContain('13 Nov');
    expect(catchUpLine(r(), status(), null)).toBeTruthy();
    expect(catchUpLine(r(), status(), null)).not.toContain('13 Nov');
  });
  it('a finished build: the files read and the pages written', () => {
    const line = catchUpLine(r({ changedFiles: 14, started: true }), done(3), '13 Nov')!;
    expect(line).toMatch(/\b14\b/);
    expect(line).toMatch(/\b3\b/);
  });
  it('a build that stopped says so: it differs from a finished one and keeps the counts', () => {
    const stopped = catchUpLine(r({ changedFiles: 14, started: true }), done(3, 'provider'), null)!;
    const finished = catchUpLine(r({ changedFiles: 14, started: true }), done(3), null)!;
    expect(stopped).toMatch(/\b14\b.*\b3\b/);
    expect(stopped).not.toBe(finished);
  });
  it('a build that is still running shows only the files read (the progress line shows beside it)', () => {
    const running = catchUpLine(
      r({ changedFiles: 14, started: true }),
      status({ running: true, last: { reason: 'finished', message: 'x', spentUsd: 1, written: 7 } }),
      null,
    )!;
    expect(running).toMatch(/\b14\b/);
    expect(running).not.toMatch(/\b7\b/);
    expect(catchUpLine(r({ changedFiles: 14, started: true }), null, null)).toBe(running);
  });
  describe('after a build was started, the status of the build before it is not used', () => {
    const old = { reason: 'provider', message: 'x', spentUsd: 1, written: 7 };
    const click = { last: old };
    const started = r({ changedFiles: 3, started: true });
    it('a stale status (the previous build still in last) shows no page count', () => {
      const line = catchUpLine(started, status({ last: old }), '13 Nov', click)!;
      expect(line).toMatch(/\b3\b/);
      expect(line).not.toMatch(/\b7\b/);
      expect(catchUpTick(started, status({ last: old }), click)).toBe(false);
    });
    it('a running status shows only the files read here, and the card carries the progress', () => {
      const running = status({
        running: true,
        last: null,
        progress: { written: 1, planned: 4, steps: 2, spentUsd: 0.1 } as NotesStatus['progress'],
      });
      expect(catchUpLine(started, running, '13 Nov', click)).toBe(
        catchUpLine(started, status({ last: old }), '13 Nov', click),
      );
      expect(cardView(project(), running, null, false, NOW).progress).not.toBeNull();
    });
    it('a new finished status shows the full line and the tick', () => {
      const finished = status({ last: { reason: 'finished', message: 'x', spentUsd: 0.5, written: 2 } });
      const line = catchUpLine(started, finished, '13 Nov', click)!;
      expect(line).toMatch(/\b3\b.*\b2\b/);
      expect(catchUpTick(started, finished, click)).toBe(true);
    });
  });
  it('no agreement, so only the code was read', () => {
    const line = catchUpLine(r({ changedFiles: 2, off: true }), status(), null)!;
    expect(line).toMatch(/\b2\b/);
    expect(catchUpLine(r({ changedFiles: 0, off: true }), status(), '13 Nov')).toBe(
      catchUpLine(r(), status(), '13 Nov'),
    );
  });
  it('blocked: the files read, then the sentence main wrote', () => {
    const line = catchUpLine(r({ changedFiles: 2, blocked: 'Add an API key for Anthropic first.' }), status(), null)!;
    expect(line).toMatch(/\b2\b/);
    expect(line).toContain('Add an API key for Anthropic first.');
  });
  describe('a catch-up that changed no file', () => {
    const started = r({ started: true });
    type Last = NonNullable<NotesStatus['last']>;
    const ended = (over: Partial<Last> = {}, pendingHistory = 0): NotesStatus =>
      status({ pendingHistory, last: { reason: 'finished', message: 'x', spentUsd: 1, written: 0, ...over } });
    const stage = (name: string, steps: number) => ({
      name,
      ms: 1,
      steps,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
    });
    const refused = { code: 'account:history_waits', message: 'why' };

    it('says history was read when it was, and counts no files or pages that are none', () => {
      for (const name of ['decisions', 'history']) {
        const line = catchUpLine(started, ended({ stages: [stage(name, 2)] }), '13 Nov')!;
        expect(line).toMatch(/history/i);
        expect(line).not.toMatch(/\b0\b/);
        expect(line).not.toContain('13 Nov');
      }
    });
    it('says that only some was read when some is left', () => {
      const all = catchUpLine(started, ended({ stages: [stage('history', 1)] }), null)!;
      const some = catchUpLine(started, ended({ stages: [stage('history', 1)], historyStop: refused }, 3), null)!;
      expect(some).toMatch(/history/i);
      expect(some).not.toBe(all);
    });
    it('gives no line, so no tick, when the history was refused and nothing else happened', () => {
      expect(catchUpLine(started, ended({ historyStop: refused }, 3), '13 Nov')).toBeNull();
      expect(catchUpLine(started, ended({ historyStop: refused, stages: [stage('history', 0)] }, 3), null)).toBeNull();
    });
    it('says nothing changed when nothing did', () => {
      expect(catchUpLine(started, ended({ stages: [stage('map', 1)] }), '13 Nov')).toBe(
        catchUpLine(r(), status(), '13 Nov'),
      );
    });
    it('counts the pages alone when only pages were written', () => {
      const line = catchUpLine(started, ended({ written: 2 }), null)!;
      expect(line).toMatch(/\b2\b/);
      expect(line).not.toMatch(/\b0\b/);
    });
    it('has no line while the build runs, or when it stopped with nothing done', () => {
      expect(catchUpLine(started, status({ running: true, last: null }), '13 Nov')).toBeNull();
      expect(catchUpLine(started, ended({ reason: 'provider' }), '13 Nov')).toBeNull();
    });
    it('gives a blocked catch-up its sentence alone', () => {
      expect(catchUpLine(r({ blocked: 'Why not.' }), status(), null)).toBe('Why not.');
    });
  });
  describe('the tick', () => {
    const fin = (reason: string): NotesStatus => status({ last: { reason, message: 'x', spentUsd: 1, written: 2 } });
    const started = r({ changedFiles: 3, started: true });
    it('shows for a finished or nothing-to-do build that is not running', () => {
      expect(catchUpTick(started, fin('finished'))).toBe(true);
      expect(catchUpTick(started, fin('nothing-to-do'))).toBe(true);
    });
    it('never on a stopped build, while running, when blocked, off, or nothing started', () => {
      expect(catchUpTick(started, fin('provider'))).toBe(false);
      expect(catchUpTick(started, { ...fin('finished'), running: true })).toBe(false);
      expect(catchUpTick(started, null)).toBe(false);
      expect(catchUpTick(r({ started: true, blocked: 'x' }), fin('finished'))).toBe(false);
      expect(catchUpTick(r({ off: true }), fin('finished'))).toBe(false);
      expect(catchUpTick(r(), fin('finished'))).toBe(false);
      expect(catchUpTick(null, fin('finished'))).toBe(false);
    });
  });
});

describe('a prepare that did not start', () => {
  const sentence = 'Reading the project did not start. Try again.';
  const notStarted = { reason: 'not-started', message: sentence, spentUsd: 0, written: 0 };
  it('shows the stored reason in the three states that offer a prepare', () => {
    const notRead = cardView(
      project({ indexed: false, hasIndexFile: false, summary: null }),
      status({ notes: [], consent: null, last: notStarted }),
      null,
    );
    expect(notRead).toMatchObject({ status: 'not-read', reason: sentence });
    const codeOnly = cardView(project(), status({ notes: [], consent: null, last: notStarted }), null);
    expect(codeOnly).toMatchObject({ status: 'not-prepared', reason: sentence });
    const off = cardView(project(), status({ consent: { on: false }, last: notStarted }), null);
    expect(off).toMatchObject({ status: 'not-prepared', reason: sentence });
  });
  it('shows no reason without such a result, or for another reason, or without a message', () => {
    expect(
      cardView(project({ indexed: false, summary: null }), status({ notes: [], consent: null }), null).reason,
    ).toBeNull();
    expect(
      cardView(project(), status({ notes: [], consent: null, last: { ...notStarted, reason: 'provider' } }), null)
        .reason,
    ).toBeNull();
    expect(
      cardView(project(), status({ notes: [], consent: null, last: { ...notStarted, message: '' } }), null).reason,
    ).toBeNull();
    expect(cardView(project(), status(), null).reason).toBeNull();
  });
});

describe('cardView: a running build wins over a stale reading flag', () => {
  it('p.indexing true and the notes status running: the preparing card with the build Stop, rows from the notes status', () => {
    const v = cardView(
      project({ indexing: true }),
      status({ running: true, progress: null }),
      { projectId: 'p1', phase: 'code', done: 1, total: 2, thenBuild: true },
      false,
      NOW,
    );
    expect(v).toMatchObject({ status: 'preparing', stop: 'build', startDisabled: true });
    expect(keys(v)).toEqual(['index:done', 'map:waiting', 'decisions:waiting', 'pages:waiting', 'files:waiting']);
  });
  it('p.indexing true and a build that is ready with notes: ready and running with the build Stop', () => {
    const ready = status({
      running: true,
      progress: { written: 9, planned: 9, steps: 1, spentUsd: 1, ready: true, priced: true, rows: [] },
    });
    expect(cardView(project({ indexing: true }), ready, null, false, NOW)).toMatchObject({
      status: 'ready',
      stop: 'build',
      progress: null,
    });
  });
  it('p.indexing true and nothing running in the notes status stays the reading card', () => {
    expect(cardView(project({ indexing: true }), status({ running: false }), null, false, NOW)).toMatchObject({
      status: 'reading',
      stop: 'index',
    });
  });
});

describe('cardView: a build that is ready but has no notes yet', () => {
  it('is the ordinary preparing card, with rows, an estimate and the build Stop', () => {
    const rows = [
      { name: 'map' as const, state: 'done' as const, ms: 50_000, topics: 3 },
      { name: 'files' as const, state: 'running' as const, startedAt: NOW },
    ];
    const v = cardView(
      project(),
      status({
        running: true,
        notes: [],
        progress: { written: 0, planned: 0, steps: 1, spentUsd: 0.1, ready: true, priced: true, estimated: true, rows },
      }),
      null,
      false,
      NOW,
    );
    expect(v).toMatchObject({ status: 'preparing', stop: 'build', ask: false, background: null, start: 'none' });
    expect(v.progress?.rows.map((x) => x.key)).toEqual(['index', 'map', 'files']);
    expect(v.progress?.left).not.toBeNull();
  });
});

describe('stopCall: which call each Stop makes', () => {
  const api = () => ({
    notesStop: vi.fn().mockResolvedValue(undefined),
    projectIndexCancel: vi.fn().mockResolvedValue(undefined),
  });
  it('a build stop calls notesStop with the project id and nothing else', async () => {
    const a = api();
    await stopCall('build', 'p1', a);
    expect(a.notesStop).toHaveBeenCalledExactlyOnceWith('p1');
    expect(a.projectIndexCancel).not.toHaveBeenCalled();
  });
  it('a read stop calls projectIndexCancel with the project id and nothing else', async () => {
    const a = api();
    await stopCall('index', 'p2', a);
    expect(a.projectIndexCancel).toHaveBeenCalledExactlyOnceWith('p2');
    expect(a.notesStop).not.toHaveBeenCalled();
  });
  it('a failure comes back to the caller', async () => {
    const a = { notesStop: vi.fn().mockRejectedValue(new Error('no')), projectIndexCancel: vi.fn() };
    await expect(stopCall('build', 'p1', a)).rejects.toThrow('no');
  });
});

describe('stopButton: how Stop is named and when it is disabled', () => {
  it('is named for what it stops, with the project, and is enabled', () => {
    const read = stopButton('index', 'payments-api', false);
    const build = stopButton('build', 'payments-api', false);
    expect(read).toMatchObject({ disabled: false });
    expect(build).toMatchObject({ disabled: false });
    expect(read.ariaLabel).toContain('payments-api');
    expect(build.ariaLabel).toContain('payments-api');
    expect(read.ariaLabel).not.toBe(build.ariaLabel);
  });
  it('once pressed it is disabled and its name no longer offers to stop the project', () => {
    for (const kind of ['index', 'build'] as const) {
      const pressed = stopButton(kind, 'payments-api', true);
      expect(pressed.disabled).toBe(true);
      expect(pressed.ariaLabel).not.toBe(stopButton(kind, 'payments-api', false).ariaLabel);
    }
  });
});

describe('cardView: a first read or a first prepare has no Start meeting', () => {
  const first = status({ notes: [], consent: null });
  it('a first read has none, and the facts line leaves the file count to the first row', () => {
    const v = cardView(
      project({ indexing: true }),
      first,
      { projectId: 'p1', phase: 'code', done: 3, total: 10 },
      false,
      NOW,
    );
    expect(v).toMatchObject({ status: 'reading', start: 'none', stop: 'index', facts: null });
    expect(cardView(project({ indexing: true }), null, null, false, NOW)).toMatchObject({ start: 'none', facts: null });
  });
  it('a first prepare has none, with its rows and no facts line, and the first row carries the file count', () => {
    const v = cardView(project(), status({ running: true, notes: [], progress: null }), null, false, NOW);
    expect(v).toMatchObject({ status: 'preparing', start: 'none', facts: null });
    expect(v.progress?.rows[0]).toMatchObject({ key: 'index' });
    expect(v.progress?.rows[0].detail).toContain('412');
  });
  it('the button appears once the progress reports ready with pages stored', () => {
    const v = cardView(
      project(),
      status({ running: true, progress: { written: 1, planned: 9, steps: 1, spentUsd: 0.1, ready: true } }),
      null,
      false,
      NOW,
    );
    expect(v).toMatchObject({ status: 'ready', start: 'start', startDisabled: false });
  });
  it('pages that landed during a run that is not ready make a disabled Start meeting', () => {
    // NotesStatus.notes lists every stored page while a build runs, and no field tells a first prepare from a later run
    // (`last` is kept only for this session, and `progress.estimated` is also true for a later run that rewrites the overview).
    const v = cardView(
      project(),
      status({ running: true, progress: { written: 1, planned: 9, steps: 1, spentUsd: 0.1, ready: false } }),
      null,
      false,
      NOW,
    );
    expect(v).toMatchObject({ status: 'preparing', start: 'start', startDisabled: true });
    const later = cardView(
      project(),
      status({ running: true, last: { reason: 'finished', message: '', spentUsd: 1, written: 9 }, progress: null }),
      null,
      false,
      NOW,
    );
    expect(later).toMatchObject({ status: 'preparing', start: 'start', startDisabled: true });
  });
  it('a later run over a project that has notes keeps it (disabled) while the rows show', () => {
    expect(cardView(project(), status({ running: true, progress: null }), null, false, NOW)).toMatchObject({
      status: 'preparing',
      start: 'start',
      startDisabled: true,
    });
  });
  it('a later run over a project that has notes keeps the facts line, because it says what a meeting would use now', () => {
    expect(cardView(project(), status({ running: true, progress: null }), null, false, NOW).facts).not.toBeNull();
    const read = cardView(
      project({ indexing: true }),
      status(),
      { projectId: 'p1', phase: 'code', done: 3, total: 10 },
      false,
      NOW,
    );
    expect(read).toMatchObject({ status: 'reading', start: 'start', startDisabled: true });
    expect(read.facts).not.toBeNull();
  });
  it('notes written without an agreement on record are not usable by a meeting: only the file count shows', () => {
    const v = cardView(
      project({ indexing: true }),
      status({ consent: null }),
      { projectId: 'p1', phase: 'code', done: 3, total: 10 },
      false,
      NOW,
    );
    expect(v.facts).toBeNull();
  });
});

describe('cardView: what is missing is said on the card', () => {
  const notes = [note({ id: 'f', kind: 'feature', status: 'fresh' })];
  const prepared = (over: Partial<NotesStatus> = {}): CardView => cardView(project(), status({ notes, ...over }), null);

  it('has an ordinary line with the numbers on a ready card with files left out and parts declined', () => {
    const v = prepared({ leftOut: { files: 3, parts: 2, outdated: 0 } });
    expect(v.status).toBe('ready');
    expect(v.stoppedLine).toMatchObject({ error: false });
    expect(v.stoppedLine!.text).toMatch(/3 files/);
    expect(v.stoppedLine!.text).toMatch(/2 parts/);
    expect(liveText(v, null)).toContain('3 files');
    expect(prepared().stoppedLine).toBeNull();
  });

  it('adds it to the line about history left to read', () => {
    const v = prepared({ pendingHistory: 7, leftOut: { files: 1, parts: 0, outdated: 0 } });
    expect(v.status).toBe('history-left');
    expect(v.stoppedLine!.text).toContain(HISTORY_UNREAD_LINE);
    expect(v.stoppedLine!.text).toContain('1 file ');
  });

  it('says on an out-of-date card how many pages were declined, and offers Catch up', () => {
    const v = prepared({
      notes: [note({ id: 'f', kind: 'feature', status: 'stale' })],
      leftOut: { files: 0, parts: 0, outdated: 2 },
    });
    expect(v.status).toBe('out-of-date');
    expect(v.stoppedLine!.text).toMatch(/2 pages/);
    expect(v.fix).toMatchObject({ kind: 'catch-up', disabled: false });
  });

  it.each([
    ['a preparation that was cut off', () => prepared({ missing: 2 }), 'Continue preparing'],
    [
      'a reading that was cut off',
      () => cardView(project({ indexed: false, hasIndexFile: true }), status({ notes: [] }), null),
      'Prepare project',
    ],
  ])('says what to press after %s', (_name, view, label) => {
    const v = view();
    expect(v.fix!.label).toBe(label);
    expect(v.stoppedLine!.text).toContain(label);
    expect(v.stoppedLine!.error).toBe(false);
  });

  it('says why a folder that is not there is a problem', () => {
    const v = cardView(project({ folderExists: false }), status({ notes }), null);
    expect(v.stoppedLine).toMatchObject({ error: true });
    expect(v.menu.remove).toBe(true);
  });
});

describe('cardView: code that could not be read', () => {
  const summary = { ...project().summary!, codeProblem: 'why the code was not read' };
  const notes = [note({ id: 'f', kind: 'feature', status: 'fresh' })];

  it('says why on a project that was never read, with Prepare project usable', () => {
    const v = cardView(
      project({ indexed: false, hasIndexFile: true, summary }),
      status({ notes: [], consent: null }),
      null,
    );
    expect(v).toMatchObject({
      status: 'not-read',
      reason: summary.codeProblem,
      stoppedLine: null,
      fix: { kind: 'read', disabled: false },
    });
  });

  it('says why on a project that was read before, which stays usable', () => {
    const v = cardView(project({ summary }), status({ notes }), null);
    expect(v).toMatchObject({ status: 'ready', reason: summary.codeProblem, start: 'start', ask: true });
  });

  it('has no catch-up line of its own', () => {
    const result = {
      changedFiles: 0,
      stalePages: 0,
      started: false,
      off: false,
      blocked: 'why',
      codeUnread: true as const,
    };
    expect(catchUpLine(result, status({ notes }), '13 Nov')).toBeNull();
  });
});

describe('cardView: an index another version made', () => {
  const p = homeProject({ indexed: false, summary: null, indexProblem: 'WHY' });
  it.each([
    ['with a status', notesStatus()],
    ['before the status is in', null],
  ])('says why and offers no button that cannot help, %s', (_name, status) => {
    expect(cardView(p, status, null)).toMatchObject({
      reason: 'WHY',
      fix: null,
      start: 'none',
      ask: false,
      menu: { remove: true },
    });
  });
});

describe('cardView: notes that are not complete', () => {
  const notes = [note({ id: 'f', kind: 'feature', status: 'fresh' })];
  const card = (over: Partial<NotesStatus>) => cardView(project(), status({ notes, missing: 1, ...over }), null);
  const finished = { reason: 'finished', message: 'WHAT IS LEFT', spentUsd: 0, written: 1 };

  it('claims no interruption that was not seen', () => {
    expect(card({}).stoppedLine!.text).not.toMatch(/cut off/i);
  });

  it('shows what a finished build could name, and keeps what to press', () => {
    const v = card({ last: { ...finished, incomplete: true } });
    expect(v.stoppedLine!.text).toContain('WHAT IS LEFT');
    expect(v.stoppedLine!.text).toContain('Continue preparing');
  });

  it('says nothing of a finished build that left nothing', () => {
    expect(card({ last: finished }).stoppedLine!.text).not.toContain('WHAT IS LEFT');
  });
});

describe('cardView: code that could not be read, on a prepared project', () => {
  const p = project({ summary: { ...project().summary!, codeProblem: 'WHY' } });
  const notes = [note({ id: 'f', kind: 'feature', status: 'fresh' })];
  const stopped = { last: { reason: 'error', message: 'E', spentUsd: 0, written: 0 } };

  const rows: Array<[string, Partial<NotesStatus>]> = [
    ['stopped', stopped],
    ['not finished', { missing: 2 }],
    ['history left', { pendingHistory: 3 }],
  ];

  it.each(rows)('goes on from the code read before, with the button its line names: %s', (_name, over) => {
    const v = cardView(p, status({ notes, ...over }), null);
    expect(v).toMatchObject({ reason: 'WHY' });
    expect(v.fix).toEqual(cardView(project(), status({ notes, ...over }), null).fix);
  });

  it.each(rows)('offers to read again, and names no other button, when there is no code: %s', (_name, over) => {
    const empty = project({ summary: { ...p.summary!, nothingRead: true } });
    const v = cardView(empty, status({ notes, ...over }), null);
    expect(v).toMatchObject({ fix: { kind: 'catch-up' }, reason: 'WHY', stoppedLine: null });
  });

  it('leaves the way in to a project with no agreement as it was', () => {
    expect(cardView(p, status({ notes, consent: null, usable: false }), null).fix).toMatchObject({ kind: 'prepare' });
  });
});

describe('cardView: history left unread in a project that is ready', () => {
  const notes = [note({ id: 'f', kind: 'feature', status: 'fresh' })];
  const stop = (code: string): NotesStatus['last'] => ({
    reason: 'finished',
    message: '',
    spentUsd: 0,
    written: 0,
    historyStop: { code, message: 'WHAT TO DO' },
  });
  const card = (over: Partial<NotesStatus>) => cardView(project(), status({ notes, ...over }), null);

  it('says why it stopped, offers to read the rest, and announces it', () => {
    const v = card({ pendingHistory: 5, last: stop('no credit') });
    expect(v).toMatchObject({ statusText: 'Ready', start: 'start', startDisabled: false, ask: true });
    expect(v.fix).toMatchObject({ label: 'Read the rest', disabled: false });
    expect(v.stoppedLine).toEqual({ text: `${HISTORY_UNREAD_LINE} WHAT TO DO`, error: false });
    expect(liveText(v, null)).toContain('WHAT TO DO');
  });

  // Only the account's history_waits turns the button into Catch up on changes.
  it.each(['account:project_work_used', 'account:rate_limited'])('offers to read the rest after %s', (code) => {
    expect(card({ pendingHistory: 5, last: stop(code) }).fix).toMatchObject({
      kind: 'history',
      label: 'Read the rest',
    });
  });

  it('cannot be pressed while the meeting that paused it runs, and says why', () => {
    const v = card({ pendingHistory: 5, last: stop('meeting'), blocked: 'WHY NOT NOW' });
    expect(v.fix).toMatchObject({ label: 'Read the rest', disabled: true });
    // The history's own line gives the meeting, so it is not said a second time, and the button is described by that line.
    expect(v).toMatchObject({ blocked: null, fixSaysWhy: true });
    expect(v.stoppedLine!.text).toContain('WHAT TO DO');
    expect(v).toMatchObject({ start: 'start', ask: true });
  });

  it('counts the pieces that could not be read when none is waiting, and promises no button', () => {
    const v = card({ historyLeftOut: 3 });
    expect(v).toMatchObject({ status: 'ready', statusText: 'Ready', start: 'start', ask: true });
    expect(v.stoppedLine).toMatchObject({ error: false });
    expect(v.stoppedLine!.text).toContain('3 pieces');
    expect(v.fix).toEqual(card({}).fix);
    expect(card({ historyLeftOut: 1 }).stoppedLine!.text).toContain('1 piece');
    expect(card({ historyLeftOut: 3, pendingHistory: 2 }).stoppedLine!.text).not.toContain('3 pieces');
  });

  // The reason names Read the rest, which these cards do not offer: their own button reads the history too.
  it.each([
    ['out of date', { notes: [note({ status: 'stale' })] }],
    ['not finished', { missing: 2 }],
  ])('keeps the button of a card that is %s, and mentions the history after its own line', (_name, over) => {
    const without = card(over);
    const v = card({ ...over, pendingHistory: 5, last: stop('no credit') });
    expect(v.status).toBe(without.status);
    expect(v.fix).toEqual(without.fix);
    expect(v.stoppedLine!.text).toBe([without.stoppedLine?.text, HISTORY_UNREAD_LINE].filter(Boolean).join(' '));
  });

  it('keeps Continue preparing for a preparation that did not get to ready', () => {
    const v = card({ pendingHistory: 5, last: { reason: 'error', message: 'E', spentUsd: 0, written: 0 } });
    expect(v.fix).toMatchObject({ label: 'Continue preparing' });
    expect(v.stoppedLine!.text).toBe('E');
  });
});
