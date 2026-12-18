import { describe, expect, it, vi } from 'vitest';
import { NoteRepo } from '../../../../src/main/brain/index/store/notes';
import { Store } from '../../../../src/main/brain/index/store';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { CatchUp } from '../../../../src/main/services/notes/catch-up';
import { ProjectConnect } from '../../../../src/main/services/project/project-connect';
import type { NotesService } from '../../../../src/main/services/notes/notes';
import { buildNotes } from '../../../../src/main/services/notes/build/orchestrator';
import { stagedAgent } from '../../../helpers/staged-agent';
import { INVOKE_ARGS, IPC } from '../../../../src/shared/ipc-contract';
import { rawSql } from '../../../helpers/raw-sql';
import {
  dbPath,
  MODEL,
  usage,
  FQ,
  FN,
  fixtureMap,
  fixturePage,
  fixtureOverview,
  fixtureRun,
  setup,
  storeRecord,
  settled,
  markHistoryMined,
} from '../../../helpers/notes-service';
import { MEETING_RUNNING, PREPARE_FIRST } from '../../../../src/main/services/project/consent-text';
import { ACCOUNT_SENTENCES } from '../../../../src/shared/account-reasons';

describe('the project notes can be used (the one rule: agreement on and a page written)', () => {
  const putPage = (): void => {
    const s = new Store(dbPath);
    new NoteTree(s).put(
      {
        id: 'system',
        kind: 'system',
        parent: null,
        title: 'Overview',
        text: '## What it is\nA billing job service.',
        links: [],
        related: [],
        status: 'ok',
        model: 'm',
      },
      Date.UTC(2026, 10, 1),
    );
    s.close();
  };

  it('is false with no agreement, with an agreement and no page, and with a page and no agreement; true with both', () => {
    const { svc } = setup();
    expect(svc.status('p1').usable).toBe(false);
    expect(svc.usable('p1')).toBe(false);
    svc.grantConsent('p1');
    expect(svc.status('p1').usable).toBe(false);
    expect(svc.usable('p1')).toBe(false);
    putPage();
    expect(svc.status('p1').usable).toBe(true);
    expect(svc.usable('p1')).toBe(true);
    storeRecord({ on: false });
    expect(svc.status('p1').usable).toBe(false);
    expect(svc.usable('p1')).toBe(false);
  });

  it('is false for a project with no index, and an unknown project is refused', () => {
    const { svc } = setup({ openStore: () => null });
    expect(svc.status('p1').usable).toBe(false);
    expect(svc.usable('p1')).toBe(false);
    expect(() => svc.usable('nope')).toThrow();
  });
});

describe('status says when no answers key is usable', () => {
  it('a key and a model: no flag, and the provider is named', () => {
    const { svc } = setup();
    expect(svc.status('p1')).toMatchObject({ needsKey: false, keyProvider: 'Anthropic (Claude)' });
  });

  it('no key stored for a provider that needs one: the flag is up, and it agrees with the blocked sentence', () => {
    const { svc, state } = setup();
    state.key = null;
    const s = svc.status('p1');
    expect(s).toMatchObject({
      needsKey: true,
      needs: 'key',
      keyProvider: 'Anthropic (Claude)',
      blocked: expect.stringContaining('Anthropic (Claude)'),
    });
  });

  it('a key stored but the provider still not usable: the flag says a model is missing, with the model sentence', () => {
    const { svc } = setup({ hasKey: () => true, llm: () => null });
    expect(svc.status('p1')).toMatchObject({
      needsKey: true,
      needs: 'model',
      keyProvider: 'Anthropic (Claude)',
      blocked: expect.stringContaining('Anthropic (Claude)'),
    });
  });

  it('the account provider with no token stored: the flag asks for a sign-in, with the not-signed-in sentence, and Build, Catch up and the meeting are blocked up front', async () => {
    const { svc, state } = setup({
      hasKey: () => state.key !== null,
      llm: () => ({ provider: 'howdunnit', model: MODEL, apiKey: state.key, pricing: 'known' }),
    });
    state.provider = 'howdunnit';
    state.key = null;
    // The account needs no key, so the notes model call is built (it is the token that is missing).
    expect(svc.status('p1')).toMatchObject({
      needsKey: true,
      needs: 'sign-in',
      blocked: ACCOUNT_SENTENCES.not_signed_in,
    });
    expect(svc.llmGap()).toEqual({ needs: 'sign-in', sentence: ACCOUNT_SENTENCES.not_signed_in });
    svc.grantConsent('p1');
    await expect(svc.build('p1')).rejects.toThrow(ACCOUNT_SENTENCES.not_signed_in);
    state.key = 'session-token';
    expect(svc.status('p1')).toMatchObject({ needsKey: false, needs: null, blocked: null });
  });

  it('a usable provider needs nothing', () => {
    const { svc } = setup();
    expect(svc.status('p1')).toMatchObject({ needsKey: false, needs: null });
  });

  it('a provider that needs no key, with a model: no flag', () => {
    const { svc, state } = setup();
    state.provider = 'ollama';
    state.key = null;
    expect(svc.status('p1')).toMatchObject({ needsKey: false, keyProvider: 'Ollama' });
    expect(svc.status('p1')).toMatchObject({ needs: null, blocked: null });
  });

  it('no model chosen: the flag is up, and it agrees with the blocked sentence', () => {
    const { svc, state } = setup();
    state.provider = 'ollama';
    state.model = '';
    expect(svc.status('p1')).toMatchObject({
      needsKey: true,
      needs: 'model',
      keyProvider: 'Ollama',
      blocked: expect.stringContaining('Ollama'),
    });
  });

  it('does not depend on the project: it is the same for a project with no index and for one whose index is current', () => {
    for (const key of ['k-test', null]) {
      const { svc, state } = setup({ openStore: () => null });
      state.key = key;
      expect(svc.status('p1').needsKey).toBe(key === null);
      const withIndex = setup();
      withIndex.state.key = key;
      expect(withIndex.svc.status('p1').needsKey).toBe(key === null);
    }
  });

  it('needsKey is true exactly when the reason code says a key or a model is missing, and then what blocks names the provider', () => {
    for (const [provider, key, model] of [
      ['anthropic', 'k', 'm'],
      ['anthropic', null, 'm'],
      ['ollama', null, 'm'],
      ['ollama', null, ''],
    ] as const) {
      const { svc, state } = setup();
      state.provider = provider;
      state.key = key;
      state.model = model;
      const s = svc.status('p1');
      expect(s.needsKey, `${provider} ${String(key)} ${model}`).toBe(s.needs === 'key' || s.needs === 'model');
      if (s.needs !== null) expect(s.blocked).toContain(s.keyProvider);
      else expect(s.blocked).toBeNull();
    }
  });
});

describe('the channels', () => {
  it('take a project id, never a path, and exact argument counts', () => {
    for (const ch of [IPC.notesBuild, IPC.notesStatus, IPC.notesStop] as const) {
      expect(INVOKE_ARGS[ch].safeParse(['p1']).success).toBe(true);
      expect(INVOKE_ARGS[ch].safeParse(['C:\\project']).success).toBe(false);
      expect(INVOKE_ARGS[ch].safeParse(['../x']).success).toBe(false);
      expect(INVOKE_ARGS[ch].safeParse([]).success).toBe(false);
      expect(INVOKE_ARGS[ch].safeParse(['p1', 'extra']).success).toBe(false);
    }
  });
});

describe('build', () => {
  it('runs the job in the background, then lists the notes', async () => {
    markHistoryMined();
    const { svc } = setup();
    svc.grantConsent('p1');
    await svc.build('p1');
    await settled(svc);
    const s = svc.status('p1');
    expect(s.running).toBe(false);
    expect(s.last).toMatchObject({
      reason: 'finished',
      written: 4,
      pages: { written: 3, planned: 3 },
      historyRemaining: 0,
    });
    expect(s.last!.stages!.map((st) => st.name)).toEqual(['map', 'pages', 'system']);
    expect(s.notes.map((n) => [n.id, n.kind]).sort()).toEqual([
      ['a', 'feature'],
      ['b', 'feature'],
      ['c', 'feature'],
      ['system', 'system'],
    ]);
    expect(s.notes[0]).not.toHaveProperty('chars');
    expect(s.missing).toBe(0);
    expect(s.progress).toBeNull();
  });

  it('reads no note text to report a project status', async () => {
    markHistoryMined();
    const { svc } = setup();
    svc.grantConsent('p1');
    await svc.build('p1');
    await settled(svc);
    const get = vi.spyOn(NoteRepo.prototype, 'get');
    try {
      const s = svc.status('p1');
      expect(s.notes.length).toBeGreaterThan(1);
      expect(get).not.toHaveBeenCalled();
    } finally {
      get.mockRestore();
    }
  });

  it('sends the tab numbers and fixed words only, never a topic title or page text', async () => {
    const { svc } = setup();
    svc.grantConsent('p1');
    await svc.build('p1');
    await settled(svc);
    const s = svc.status('p1');
    expect(s.last!.pages).toEqual({ written: 3, planned: 3 });
    expect(s.last!.coverage).toMatchObject({ claimed: expect.any(Number), total: expect.any(Number) });
    const sent = JSON.stringify({ progress: s.progress, last: s.last });
    for (const title of ['Billing', 'Release notes', 'Queue', 'About a.']) expect(sent).not.toContain(title);
    for (const st of s.last!.stages!)
      expect(
        Object.keys(st)
          .filter((k) => k !== 'wallMs')
          .sort(),
      ).toEqual(['costUsd', 'inputTokens', 'ms', 'name', 'outputTokens', 'steps']);
  });

  it('reports the stage, pages and coverage while it runs', async () => {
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
    for (let i = 0; i < 200 && !svc.status('p1').progress; i++) await new Promise((r) => setTimeout(r, 10));
    const p = svc.status('p1').progress;
    expect(p).not.toBeNull();
    expect(typeof p!.stage).toBe('string');
    expect(typeof p!.pagesWritten).toBe('number');
    expect(typeof p!.pagesPlanned).toBe('number');
    expect(Object.keys(p!)).not.toContain('refresh');
    release();
    await settled(svc);
  });

  it('refuses without consent, during indexing, during a meeting, without a key, or twice at once', async () => {
    const { svc, state } = setup();
    await expect(svc.build('p1')).rejects.toThrow(PREPARE_FIRST);
    svc.grantConsent('p1');
    state.indexing = true;
    await expect(svc.build('p1')).rejects.toThrow();
    state.indexing = false;
    state.meeting = true;
    await expect(svc.build('p1')).rejects.toThrow(MEETING_RUNNING);
    state.meeting = false;
    state.key = null;
    await expect(svc.build('p1')).rejects.toThrow('Anthropic (Claude)');
    state.key = 'k';
    await expect(svc.build('nope')).rejects.toThrow();
  });

  it('refuses a second build while one runs', async () => {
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
    await expect(svc.build('p1')).rejects.toThrow(/already/i);
    expect(svc.status('p1').blocked).toBeNull();
    release();
    await settled(svc);
  });

  it('reports why the button is disabled', async () => {
    const { svc, state } = setup();
    expect(svc.status('p1').blocked).toBeNull();
    state.key = null;
    expect(svc.status('p1')).toMatchObject({ needs: 'key', blocked: expect.stringContaining('Anthropic (Claude)') });
    state.provider = 'openai';
    expect(svc.status('p1')).toMatchObject({ needs: 'key', blocked: expect.stringContaining('OpenAI') });
    state.provider = 'ollama';
    state.model = '';
    expect(svc.status('p1')).toMatchObject({ needs: 'model', blocked: expect.stringContaining('Ollama') });
    state.model = 'tiny';
    expect(svc.status('p1').blocked).toBeNull();
    state.provider = 'anthropic';
    state.key = 'k';
    state.indexing = true;
    const whileIndexing = svc.status('p1').blocked;
    expect(whileIndexing).toEqual(expect.any(String));
    expect(svc.status('p1').needs).toBeNull();
    state.indexing = false;
    state.meeting = true;
    expect(svc.status('p1').blocked).toEqual(expect.any(String));
    expect(svc.status('p1').blocked).not.toBe(whileIndexing);
    expect(setup({ openStore: () => null }).svc.status('p1').blocked).toBe(PREPARE_FIRST);
  });

  it('a failure ends as a fixed message that holds no provider text', async () => {
    const { svc } = setup({
      run: async () => {
        throw Object.assign(new Error('provider words'), { statusCode: 401 });
      },
    });
    svc.grantConsent('p1');
    await svc.build('p1');
    await settled(svc);
    expect(svc.status('p1').last).toMatchObject({ reason: 'error' });
    expect(JSON.stringify(svc.status('p1'))).not.toContain('provider words');
  });
});

describe('build and the plan check', () => {
  const room = { kind: 'room' as const, room: { newPages: 1, pageUpdates: 0 }, projects: { limit: 2 } };

  it('hands the build the room the account check found: one page fits, the rest wait', async () => {
    markHistoryMined();
    const log: string[] = [];
    const { svc } = setup({ run: fixtureRun(log), plan: async () => room });
    svc.grantConsent('p1');
    await svc.build('p1');
    await settled(svc);
    expect(svc.status('p1').last).toMatchObject({ reason: 'plan-pages', pages: { written: 1, planned: 3 } });
    expect(log.filter((e) => e.startsWith('page:'))).toHaveLength(1);
  });

  it.each([
    ['no check at all', undefined],
    ['a check that found nothing to apply', async () => ({ kind: 'none' as const })],
  ])('cuts nothing with %s', async (_name, plan) => {
    markHistoryMined();
    const log: string[] = [];
    const { svc } = setup({ run: fixtureRun(log), ...(plan ? { plan } : {}) });
    svc.grantConsent('p1');
    await svc.build('p1');
    await settled(svc);
    expect(svc.status('p1').last).toMatchObject({ reason: 'finished' });
    expect(log.filter((e) => e.startsWith('page:'))).toHaveLength(3);
  });
});

describe('delete', () => {
  it('removes every note and the last result; consent stays', async () => {
    const { svc } = setup();
    svc.grantConsent('p1');
    await svc.build('p1');
    await settled(svc);
    expect(svc.status('p1').notes.length).toBe(4);
    svc.delete('p1');
    const s = svc.status('p1');
    expect(s.notes).toEqual([]);
    expect(s.last).toBeNull();
    expect(s.consent).toMatchObject({ on: true });
    const raw = new Store(dbPath);
    try {
      expect((rawSql(raw, 'SELECT COUNT(*) AS n FROM note_sections_fts').get() as { n: number }).n).toBe(0);
    } finally {
      raw.close();
    }
  });

  it('refuses while a build runs, and for an unknown project', async () => {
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
    expect(() => svc.delete('p1')).toThrow();
    expect(() => svc.delete('nope')).toThrow();
    release();
    await settled(svc);
  });
});

describe('pages not written yet', () => {
  const consentOn = { on: true };
  /** Finished notes where topic c could not be written, so the final overview names only a and b. */
  async function seedFailedTopic(): Promise<void> {
    const s = new Store(dbPath);
    try {
      const run = stagedAgent({
        map: fixtureMap,
        page: (id) => (id === 'c' ? null : fixturePage(id)),
        system: () => fixtureOverview,
      }).run;
      const r = await buildNotes({
        store: s,
        projectName: 'example',
        llm: () => ({ provider: 'anthropic', model: MODEL, apiKey: 'k-test', pricing: 'known' }),
        currentProvider: () => 'anthropic',
        consent: () => ({ ...consentOn }),
        isIndexing: () => false,
        meetingActive: () => false,
        run,
      });
      expect(r.reason).toBe('finished');
      s.meta.delete('changes-baseline');
      rawSql(s, 'DELETE FROM file_changes').run();
      rawSql(s, 'DELETE FROM meta WHERE key = ?').run('notes-stale-because');
      s.meta.set('notes-consent', JSON.stringify({ ...consentOn, history: true }));
    } finally {
      s.close();
    }
  }

  it('counts the topics with no stored page, also when the final overview does not list them', async () => {
    await seedFailedTopic();
    const s = new Store(dbPath);
    expect(new NoteTree(s).node('system')!.related.sort()).toEqual(['a', 'b']);
    s.close();
    const { svc } = setup();
    expect(svc.status('p1').missing).toBe(1);
  });

  it('counts the topics a stopped build left without a page', async () => {
    const s = new Store(dbPath);
    // The build is stopped (a meeting starts) once the planner and one page are done.
    const agent = stagedAgent({ map: fixtureMap, page: fixturePage, system: () => fixtureOverview });
    const r = await buildNotes({
      store: s,
      projectName: 'example',
      llm: () => ({ provider: 'anthropic', model: MODEL, apiKey: 'k-test', pricing: 'known' }),
      currentProvider: () => 'anthropic',
      consent: () => ({ ...consentOn }),
      isIndexing: () => false,
      meetingActive: () => agent.completed() >= 2,
      pageConcurrency: 2, // one page at a time after the planner: the stop comes with one page written
      run: agent.run,
    });
    expect(r.reason).toBe('meeting');
    const unwritten = s.topics.all().filter((t) => !new NoteTree(s).node(t.id)).length;
    s.meta.set('notes-consent', JSON.stringify({ ...consentOn, history: true }));
    s.close();
    expect(unwritten).toBeGreaterThan(0);
    expect(setup().svc.status('p1').missing).toBe(unwritten + 1); // and the system page, which a stopped build has not written
  });

  it('starts a refresh after a code change on notes that have pages and no overview yet (a build stopped before the overview)', async () => {
    const s = new Store(dbPath);
    // The build is stopped (a meeting starts) once the planner and one page are done.
    const agent = stagedAgent({ map: fixtureMap, page: fixturePage, system: () => fixtureOverview });
    const r = await buildNotes({
      store: s,
      projectName: 'example',
      llm: () => ({ provider: 'anthropic', model: MODEL, apiKey: 'k-test', pricing: 'known' }),
      currentProvider: () => 'anthropic',
      consent: () => ({ ...consentOn }),
      isIndexing: () => false,
      meetingActive: () => agent.completed() >= 2,
      pageConcurrency: 2, // as in the test above: one page is written before the stop
      run: agent.run,
    });
    expect(r.reason).toBe('meeting');
    expect(new NoteTree(s).node('system')).toBeUndefined();
    s.meta.delete('changes-baseline');
    rawSql(s, 'DELETE FROM file_changes').run();
    rawSql(s, 'DELETE FROM meta WHERE key = ?').run('notes-stale-because');
    s.meta.set('notes-consent', JSON.stringify({ ...consentOn, history: true }));
    for (const rel of [FQ, FN])
      rawSql(s, 'INSERT OR REPLACE INTO file_changes (rel, change, at) VALUES (?, ?, 1)').run(rel, 'deleted');
    s.close();
    const { svc } = setup();
    expect(svc.status('p1').missing).toBeGreaterThan(0); // the pages the stop left are counted without an overview
    svc.onIndexed('p1', { autoStart: true });
    expect(svc.status('p1').running).toBe(true);
    await settled(svc);
  });

  it('does not count ids an old overview still lists after their notes were removed', async () => {
    await seedFailedTopic();
    const s = new Store(dbPath);
    const tree = new NoteTree(s);
    const system = tree.node('system')!;
    tree.put({ ...system, related: [...system.related, 'old-note-1', 'old-note-2'] });
    s.close();
    expect(setup().svc.status('p1').missing).toBe(1); // only topic c
  });

  it('starts a refresh after a code change for a topic that failed, although the overview does not list it', async () => {
    await seedFailedTopic();
    // Every note loses its files: they are dropped, none is stale, and only the failed topic is left to write.
    const s = new Store(dbPath);
    for (const rel of [FQ, FN])
      rawSql(s, 'INSERT OR REPLACE INTO file_changes (rel, change, at) VALUES (?, ?, 1)').run(rel, 'deleted');
    s.close();
    const { svc } = setup();
    svc.onIndexed('p1', { autoStart: true });
    expect(svc.status('p1').running).toBe(true);
    await settled(svc);
  });

  describe('the system page', () => {
    /** A build over the fixture project whose system page is `system` (null: the writer hands none in). */
    async function seedNotes(
      system: (() => { text: string } | null) | 'rewrite-cut',
    ): Promise<{ result: Awaited<ReturnType<typeof buildNotes>> }> {
      const s = new Store(dbPath);
      try {
        const agent = stagedAgent({
          map: fixtureMap,
          page: fixturePage,
          system: system === 'rewrite-cut' ? () => fixtureOverview : system,
        });
        const result = await buildNotes({
          store: s,
          projectName: 'example',
          llm: () => ({ provider: 'anthropic', model: MODEL, apiKey: 'k-test', pricing: 'known' }),
          currentProvider: () => 'anthropic',
          consent: () => ({ ...consentOn }),
          isIndexing: () => false,
          meetingActive: () => false,
          run: agent.run,
        });
        // What a crash leaves when a page was written after the system page and the app ended before the system page was written again.
        if (system === 'rewrite-cut') s.meta.set('overview-final', '0');
        s.meta.delete('changes-baseline');
        rawSql(s, 'DELETE FROM file_changes').run();
        s.meta.set('notes-consent', JSON.stringify({ ...consentOn, history: true }));
        return { result };
      } finally {
        s.close();
      }
    }

    it('finished notes with their system page have nothing missing', async () => {
      await seedNotes(() => fixtureOverview);
      expect(setup().svc.status('p1').missing).toBe(0);
    });

    it('a crash between the last feature page and the system page counts as missing work, and a build writes only that page', async () => {
      await seedNotes('rewrite-cut');
      const agent = stagedAgent({ map: fixtureMap, page: fixturePage, system: () => fixtureOverview });
      const { svc } = setup({ run: agent.run });
      expect(svc.status('p1').missing).toBe(1);
      expect(svc.status('p1').last).toBeNull();
      await svc.build('p1');
      await settled(svc);
      expect(agent.kinds().filter((k) => k !== 'mining')).toEqual(['system-final']);
      expect(svc.status('p1').missing).toBe(0);
    });

    it('a system page that failed without a crash counts as missing work, and a later build writes it', async () => {
      const { result } = await seedNotes(() => null);
      expect(result.reason).toBe('finished'); // the build itself ends as finished: this is why the card read Ready
      expect(setup().svc.status('p1').missing).toBe(1);
      const agent = stagedAgent({ map: fixtureMap, page: fixturePage, system: () => fixtureOverview });
      const { svc } = setup({ run: agent.run });
      await svc.build('p1');
      await settled(svc);
      expect(agent.kinds().filter((k) => k !== 'mining')).toEqual(['system-final']);
      expect(svc.status('p1').missing).toBe(0);
    });
  });
});

describe('a reason that nothing started leaves when the next action starts', () => {
  const connectFor = (svc: NotesService, over: Partial<ConstructorParameters<typeof ProjectConnect>[0]> = {}) =>
    new ProjectConnect({
      knows: () => true,
      folderExists: () => true,
      blockedReason: (id) => svc.blockedForGrant(id),
      index: async () => undefined,
      grantConsent: (id) => svc.grantConsent(id),
      build: (id) => svc.build(id),
      onIndexed: () => undefined,
      report: (id, message) => svc.reportProblem(id, message),
      clearProblem: (id) => svc.clearProblem(id),
      ...over,
    });

  it('clearProblem removes a not-started result and nothing else', async () => {
    const { svc } = setup();
    svc.reportProblem('p1', 'Nothing started.');
    expect(svc.status('p1').last).toMatchObject({ reason: 'not-started' });
    svc.clearProblem('p1');
    expect(svc.status('p1').last).toBeNull();
    svc.grantConsent('p1');
    await svc.build('p1');
    await settled(svc);
    const finished = svc.status('p1').last;
    expect(finished).toMatchObject({ reason: 'finished' });
    svc.clearProblem('p1');
    expect(svc.status('p1').last).toEqual(finished);
    expect(() => svc.clearProblem('unknown-id')).not.toThrow();
  });

  it('a prepare that did not start leaves the reason; the next prepare, once it can start, leaves none', async () => {
    const { svc, state } = setup();
    state.key = null;
    const connect = connectFor(svc);
    await connect.prepare(
      'p1',
      () => undefined,
      () => true,
    );
    await connect.whenIdle();
    expect(svc.status('p1').last).toMatchObject({ reason: 'not-started' });
    state.key = 'k-test';
    await connect.prepare(
      'p1',
      () => undefined,
      () => true,
    );
    await connect.whenIdle();
    expect(svc.status('p1').last).toBeNull();
  });

  it('a prepare that fails to start again shows the new reason, not the old one', async () => {
    const { svc, state } = setup();
    state.key = null;
    const connect = connectFor(svc);
    await connect.prepare(
      'p1',
      () => undefined,
      () => true,
    );
    await connect.whenIdle();
    const first = svc.status('p1').last?.message;
    expect(first).toBeTruthy();
    state.key = 'k-test';
    state.meeting = true;
    await connect.prepare(
      'p1',
      () => undefined,
      () => true,
    );
    await connect.whenIdle();
    const second = svc.status('p1').last;
    expect(second).toMatchObject({ reason: 'not-started' });
    expect(second?.message).not.toBe(first);
  });

  it('a catch-up that starts clears it too', async () => {
    const { svc } = setup();
    svc.grantConsent('p1');
    svc.reportProblem('p1', 'Nothing started.');
    const catchUp = new CatchUp({
      knows: () => true,
      building: (id) => svc.status(id).running,
      index: async () => undefined,
      onIndexed: (id, opts) => svc.onIndexed(id, opts),
      status: (id) => svc.status(id),
      build: (id) => svc.build(id),
      clearProblem: (id) => svc.clearProblem(id),
    });
    await catchUp.run('p1', () => undefined);
    await settled(svc);
    expect(svc.status('p1').last?.reason).not.toBe('not-started');
  });

  it('a real build result survives a new prepare and a new catch-up', async () => {
    {
      const { svc } = setup();
      svc.grantConsent('p1');
      await svc.build('p1');
      await settled(svc);
      const real = svc.status('p1').last;
      expect(real?.reason).not.toBe('not-started');
      const connect = connectFor(svc, {
        blockedReason: () => null,
        grantConsent: () => undefined,
        build: async () => undefined,
      });
      // The prepare starts and clears nothing real; nothing blocks it, so it reports nothing either.
      await connect.prepare(
        'p1',
        () => undefined,
        () => true,
      );
      await connect.whenIdle();
      expect(svc.status('p1').last).toEqual(real);
      const catchUp = new CatchUp({
        knows: () => true,
        building: () => false,
        index: async () => undefined,
        onIndexed: () => null,
        status: (id) => svc.status(id),
        build: async () => undefined,
        clearProblem: (id) => svc.clearProblem(id),
      });
      await expect(catchUp.run('p1', () => undefined)).rejects.toThrow();
      expect(svc.status('p1').last).toEqual(real);
    }
  });
});

describe('forgetting a removed project', () => {
  it('drops the last result and the deferred passes of that id, and nothing else', () => {
    const { svc } = setup();
    svc.reportProblem('p1', 'A fixed sentence.');
    expect(svc.status('p1').last?.message).toBe('A fixed sentence.');
    svc.forget('p1');
    expect(svc.status('p1').last).toBeNull();
    expect(() => svc.forget('unknown-id')).not.toThrow();
  });
});
