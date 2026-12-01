import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Store } from '../../../../src/main/brain/index/store';
import { buildMapDigest } from '../../../../src/main/brain/understand/map-digest';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { buildNotes } from '../../../../src/main/services/notes/build/orchestrator';
import type { BuildProgress } from '../../../../src/main/services/notes/build/types';
import { SECRET_SHAPES } from '../../../helpers/secret-shapes';
import {
  FILES,
  giveText,
  seedMap,
  STEP_COST,
  STEP_IN,
  STEP_OUT,
  TOPICS,
  buildDeps,
  link,
  newStore,
  pageText,
  rawMap,
  stagedAgent,
} from '../../../helpers/staged-agent';
import { MAP_FAILED, SETTINGS_NOT_WRITTEN } from '../../../../src/main/services/notes/build/messages';
import { decisionRecord } from '../../../helpers/decision-mining';

// The staged build: the map, decisions, one page per functionality, the overview (written once, from the pages). Each test
// names the rule it protects.

let store: Store;
beforeEach(() => {
  store = newStore();
});
afterEach(() => store.close());

const tree = (): NoteTree => new NoteTree(store);
const ORDER = ['planner', 'page:app', 'page:queue', 'page:billing', 'page:deploy', 'page:extra', 'system-final'];

const seedMapHere = (topics = TOPICS): void => seedMap(store, topics);

describe('stage order', () => {
  it('runs the stages in order, writes no overview before the pages and the pages by importance', async () => {
    const seenSystem: boolean[] = [];
    const agent = stagedAgent({
      onCall: (c) => c.kind === 'page' && seenSystem.push(tree().node('system') !== undefined),
    });
    const r = await buildNotes(buildDeps(store, { run: agent.run }));
    expect(r.reason).toBe('finished');
    expect(agent.kinds()).toEqual(ORDER);
    expect(seenSystem).toEqual([false, false, false, false, false]); // the overview is written once, after the pages
    expect(store.topics.all().map((t) => [t.id, t.status, t.depth])).toEqual(
      TOPICS.slice()
        .sort((a, b) => b.importance - a.importance || a.id.localeCompare(b.id))
        .map((t) => [t.id, 'written', 1]),
    );
    expect(r.pages).toEqual({ written: 5, planned: 5 });
    expect(r.message).toBe('Wrote 5 pages. 5 of 5 topics have a page.');
    expect(r.written.sort()).toEqual(['app', 'billing', 'deploy', 'extra', 'queue', 'system']);
  });

  it('keeps the system page id, lists every written topic in related, and writes it last from the leads of the pages', async () => {
    giveText(store);
    const agent = stagedAgent();
    await buildNotes(buildDeps(store, { run: agent.run }));
    const s = tree().node('system')!;
    expect(s).toMatchObject({ kind: 'system', parent: null, status: 'ok' });
    expect(s.related.slice().sort()).toEqual(['app', 'billing', 'deploy', 'extra', 'queue']);
    expect(s.text).toContain('(final)'); // the last write is the rewrite
    const last = agent.calls.at(-1)!;
    const msg = String(last.opts.messages[0].content);
    expect(msg).toContain('The app topic does its job.'); // the summary of the written page
    expect(msg).toContain('<pages>');
    expect(msg).not.toContain('Files:');
    expect(msg).toContain('File: src/app.ts'); // the code of the starting points
    expect(Object.keys(last.opts.tools).sort()).toEqual([
      'callees',
      'callers',
      'find_symbol',
      'list_tree',
      'read_range',
      'search',
      'submit_system',
    ]);
  });

  it('skips every stage that has nothing to do and makes no model call', async () => {
    const agent = stagedAgent();
    await buildNotes(buildDeps(store, { run: agent.run }));
    const again = stagedAgent();
    const r = await buildNotes(buildDeps(store, { run: again.run }));
    expect(r.reason).toBe('nothing-to-do');
    expect(again.calls).toHaveLength(0);
    expect(r.stages).toEqual([]);
  });
});

describe('the decisions stage follows the map', () => {
  const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
  const T0 = Date.UTC(2026, 0, 10, 12, 0, 0);
  const body = 'We chose to keep the retry list in memory because a restart may drop it. '.repeat(4);
  /** One commit that touches src/queue.ts (an importance-5 topic once the map is in) and one discussion that touches nothing but has more signal. */
  function seedHistory(): void {
    store.docs.replaceSource(
      'git',
      [
        {
          kind: 'commit',
          source: 'git',
          locator: SHA,
          ts: T0,
          text: `Commit ${SHA.slice(0, 7)} (2026-01-10): Keep retries in memory
${body}`,
        },
      ],
      [{ sha: SHA, path: 'src/queue.ts' }],
    );
    store.history.replaceExchanges('/h/s1.jsonl', 's1', [
      {
        seq: 0,
        ts: T0 + 1000,
        userLocator: 's1#u0',
        replyLocator: 's1#r0',
        userText: 'Which way?',
        replyText: 'Either one.',
        progressText: '',
        flags: ['choice'],
      },
    ]);
    store.files.putFile({
      path: '/h/s1.jsonl',
      kind: 'session',
      size: 1,
      mtimeMs: 1,
      present: true,
      info: JSON.stringify({ sessionId: 's1', included: true, firstTs: T0, lastTs: T0 }),
    });
  }

  it('runs the map first, reads comments and commits with the map in the index, conversations after ready', async () => {
    seedHistory();
    const agent = stagedAgent();
    const r = await buildNotes(buildDeps(store, { run: agent.run }));
    expect(r.reason).toBe('finished');
    // The planner comes first; the commit is read next, before any page; the discussion is read last, after the final overview.
    expect(agent.kinds().slice(0, 3)).toEqual(['planner', 'mining', 'page:app']);
    expect(agent.kinds().at(-2)).toBe('system-final');
    expect(agent.kinds().at(-1)).toBe('mining');
    const messages = agent.calls.filter((c) => c.kind === 'mining').map((c) => String(c.opts.messages[0].content));
    expect(messages[0]).toContain('Keep retries in memory');
    expect(messages[1]).toContain('Which way?');
    expect(r.stages.map((s) => s.name)).toEqual(['map', 'decisions', 'pages', 'system', 'history']);
    expect(r.historyRemaining).toBe(0);
  });

  it('hands the decision pass result through unchanged', async () => {
    seedHistory();
    const r = await buildNotes(buildDeps(store, { run: stagedAgent().run }));
    expect(r.historyPass).toBeDefined();
    expect(r.historyPass).toMatchObject({ episodes: 2, remaining: r.historyRemaining, leftOut: r.historyLeftOut });
    expect(r.historyPass?.drops).toBeDefined();
    expect(r.historyPass?.quality).toBeDefined();
    expect(r.historyPass?.byTier.mined).toHaveLength(3);
  });

  it('still reads the history when the map could not be made, and reports the map failure', async () => {
    seedHistory();
    const agent = stagedAgent({ map: { systemPicture: 'x', topics: [] } });
    const r = await buildNotes(buildDeps(store, { run: agent.run }));
    expect(r.reason).toBe('error');
    expect(r.message).toMatch(/map of the project could not be made/);
    expect(store.topics.all()).toHaveLength(0);
    const kinds = agent.kinds();
    // The commit is read before the build ends on the map failure; the conversation waits until the notes are ready.
    expect(kinds.filter((k) => k === 'mining')).toHaveLength(1);
    expect(kinds.lastIndexOf('planner')).toBeLessThan(kinds.indexOf('mining'));
    expect(store.decisions.minedEpisodes().size).toBe(1);
  });

  it('carries the pieces left unread by the pass bounds to the build result, and a later build reads them', async () => {
    // 160 pieces: the pass reads at most DEFAULT_MAX_EPISODES (150), the only bound on history reading, and leaves ten.
    const list = Array.from({ length: 160 }, (_, i) => ({
      sha: (i + 0x10000).toString(16).padEnd(40, '0'),
      ts: T0 + i * 60_000,
    }));
    store.docs.replaceSource(
      'git',
      list.map((c) => ({
        kind: 'commit' as const,
        source: 'git',
        locator: c.sha,
        ts: c.ts,
        text: `Commit ${c.sha.slice(0, 7)} (2026-01-10): Change ${c.sha.slice(0, 7)}
${body}`,
      })),
      list.map((c) => ({ sha: c.sha, path: 'src/queue.ts' })),
    );
    const first = stagedAgent();
    const r1 = await buildNotes(buildDeps(store, { run: first.run }));
    const read1 = first.kinds().filter((k) => k === 'mining').length;
    expect(read1).toBe(150);
    expect(r1.historyRemaining).toBe(10);
    // The next build reads the pieces that were left, and makes no call for one already read.
    const second = stagedAgent();
    const r2 = await buildNotes(buildDeps(store, { run: second.run }));
    const again = second.calls.filter((c) => c.kind === 'mining').map((c) => String(c.opts.messages[0].content));
    const before = first.calls.filter((c) => c.kind === 'mining').map((c) => String(c.opts.messages[0].content));
    expect(again.length).toBe(10);
    for (const m of again) expect(before).not.toContain(m);
    expect(r2.historyRemaining).toBe(0);
  });

  it('shows the planner no decision titles on a first build, and the recorded titles on a build that has some', async () => {
    seedHistory();
    const first = stagedAgent();
    await buildNotes(buildDeps(store, { run: first.run }));
    expect(String(first.calls.find((c) => c.kind === 'planner')!.opts.messages[0].content)).not.toContain(
      'Decisions recorded',
    );

    const other = newStore();
    other.decisions.putDecisions({ id: 'ep', hash: 'h' }, [
      decisionRecord({
        id: 'd1',
        episode: 'ep',
        title: 'Keep retries in memory',
        statement: 's',
        reason: 'r',
        alternatives: [],
        anchors: [],
        evidence: [],
        status: 'implemented',
        decidedAt: 1,
      }),
    ]);
    const second = stagedAgent();
    await buildNotes(buildDeps(other, { run: second.run }));
    expect(String(second.calls.find((c) => c.kind === 'planner')!.opts.messages[0].content)).toContain(
      'Decisions recorded:\n- Keep retries in memory',
    );
    other.close();
  });
});

describe('resume', () => {
  it('a stop with three pages written keeps them; a second build writes the rest without the planner', async () => {
    const first = stagedAgent();
    // The build is stopped (a meeting starts) once the planner and three pages are done.
    const r1 = await buildNotes(buildDeps(store, { run: first.run, meetingActive: () => first.completed() >= 4 }));
    expect(r1.reason).toBe('meeting');
    expect(first.kinds()).toEqual(['planner', 'page:app', 'page:queue', 'page:billing']);
    expect(
      store.topics
        .all()
        .filter((t) => t.status === 'written')
        .map((t) => t.id),
    ).toEqual(['app', 'queue', 'billing']);
    expect(
      store.topics
        .all()
        .filter((t) => t.status === 'planned')
        .map((t) => t.id),
    ).toEqual(['deploy', 'extra']);
    expect(r1.pages).toEqual({ written: 3, planned: 5 });
    expect(r1.message).toBe('A meeting started. Continue preparing when it ends. 3 of 5 topics have a page.');
    expect(tree().node('system')).toBeUndefined();
    const kept = ['app', 'queue', 'billing'].map((id) => tree().node(id)!);

    const second = stagedAgent();
    const r2 = await buildNotes(buildDeps(store, { run: second.run }));
    expect(r2.reason).toBe('finished');
    // The calls made: no planner, no call for the three pages already written.
    expect(second.kinds()).toEqual(['page:deploy', 'page:extra', 'system-final']);
    expect(['app', 'queue', 'billing'].map((id) => tree().node(id))).toEqual(kept);
    expect(store.topics.all().every((t) => t.status === 'written')).toBe(true);
    expect(r2.pages).toEqual({ written: 5, planned: 5 });
  });

  it('tries a failed topic again once on the next build, not more often', async () => {
    const agent = stagedAgent({ page: (id) => (id === 'billing' ? null : pageText(id)) });
    const r1 = await buildNotes(buildDeps(store, { run: agent.run }));
    expect(r1.reason).toBe('finished');
    expect(store.topics.get('billing')!.status).toBe('failed');
    expect(r1.dropped).toEqual(['billing']);
    expect(r1.pages).toEqual({ written: 4, planned: 5 });
    expect(r1.message).toContain('1 could not be written');
    expect(agent.calls.filter((c) => c.id === 'billing')).toHaveLength(1); // one run, with its two tries inside it

    const second = stagedAgent({ page: (id) => (id === 'billing' ? null : pageText(id)) });
    await buildNotes(buildDeps(store, { run: second.run }));
    expect(second.calls.filter((c) => c.id === 'billing')).toHaveLength(1);
    expect(second.kinds().filter((k) => k.startsWith('page:'))).toEqual(['page:billing']);
    expect(store.topics.get('billing')!.status).toBe('failed');

    const third = stagedAgent();
    const r3 = await buildNotes(buildDeps(store, { run: third.run }));
    expect(third.kinds()).toEqual(['page:billing', 'system-final']);
    expect(r3.pages).toEqual({ written: 5, planned: 5 });
    expect(store.topics.get('billing')!.status).toBe('written');
  });

  it('rewrites a stale page before a planned one, whatever their importance', async () => {
    await buildNotes(buildDeps(store, { run: stagedAgent().run }));
    store.topics.setTopicState('billing', { status: 'planned', depth: 0 }); // central, but planned
    tree().remove('billing');
    tree().setStatus('extra', 'stale', 5000); // minor, but stale: its file changed
    const agent = stagedAgent();
    await buildNotes(buildDeps(store, { run: agent.run }));
    expect(agent.kinds()).toEqual(['page:extra', 'page:billing', 'system-final']);
    expect(String(agent.calls[0].opts.messages[0].content)).toContain('<old-page>'); // the stale page is rewritten from its old text
    expect(store.topics.get('extra')!.status).toBe('written');
    expect(tree().node('extra')!.status).toBe('ok');
  });

  it('sets the topic of a stale page to stale, and plans again a topic whose page is gone', async () => {
    await buildNotes(buildDeps(store, { run: stagedAgent().run }));
    tree().setStatus('deploy', 'stale', 5000);
    tree().remove('app');
    const seen: Record<string, string> = {};
    const agent = stagedAgent({ onCall: (c) => c.kind === 'page' && (seen[c.id!] = store.topics.get(c.id!)!.status) });
    await buildNotes(buildDeps(store, { run: agent.run }));
    expect(seen).toEqual({ deploy: 'stale', app: 'planned' });
  });

  it('sends the build back to the planner for an important file that appeared since the map was stored', async () => {
    seedMapHere(TOPICS.slice(0, 3));
    const digest = buildMapDigest(store);
    const fresh = digest.important.find((rel) => !TOPICS.slice(0, 3).some((t) => t.file === rel));
    expect(fresh).toBeDefined();
    store.meta.set('map-seen', JSON.stringify(digest.important.filter((rel) => rel !== fresh)));
    store.topics.replaceMap(
      store.topics.all(),
      store.topics.all().flatMap((t) => store.topics.topicFiles(t.id)),
      [],
    );
    const agent = stagedAgent({ map: { systemPicture: 'x', topics: [] } });
    await buildNotes(buildDeps(store, { run: agent.run }));
    expect(agent.kinds()[0]).toBe('planner');
    expect(String(agent.calls[0].opts.messages[0].content)).toContain(fresh!);
    expect(agent.kinds().filter((k) => k.startsWith('page:'))).toHaveLength(3);
    // The planner ran before the pages and the overview.
    expect(agent.kinds().indexOf('planner')).toBeLessThan(agent.kinds().indexOf('system-final'));
  });
});

describe('a topic dropped from the map', () => {
  it('has its page removed and the system page rewritten without it, by the pages planning', async () => {
    await buildNotes(buildDeps(store, { run: stagedAgent().run }));
    expect(tree().node('deploy')).toBeDefined();
    store.fileTable.deleteFileIndex('/p/src/deploy.ts'); // every file of the topic leaves the project
    const agent = stagedAgent();
    const r = await buildNotes(buildDeps(store, { run: agent.run }));
    expect(r.reason).toBe('finished');
    expect(store.topics.get('deploy')!.status).toBe('dropped');
    expect(tree().node('deploy')).toBeUndefined();
    expect(tree().node('system')!.related.slice().sort()).toEqual(['app', 'billing', 'extra', 'queue']);
    expect(agent.kinds()).toEqual(['system-final']);
  });
});

describe('a page whose topic left the map altogether', () => {
  it('is removed when a full replan stores a map that no longer has its topic', async () => {
    await buildNotes(buildDeps(store, { run: stagedAgent().run }));
    expect(tree().node('deploy')).toBeDefined();
    // Every file of every topic leaves the project, and a new file appears: the next build plans a whole new map.
    for (const rel of FILES) store.fileTable.deleteFileIndex(`/p/${rel}`);
    const NEW = 'src/fresh.ts';
    store.fileTable.replaceFileIndex({
      path: `/p/${NEW}`,
      rel: NEW,
      lang: 'typescript',
      role: 'code',
      method: 'regex',
      lines: 20,
      pathTokens: NEW,
      symbolTokens: '',
      symbols: [],
      imports: [],
    });
    const agent = stagedAgent({ map: rawMap([{ id: 'fresh', file: NEW, importance: 3 }]) });
    await buildNotes(buildDeps(store, { run: agent.run }));
    expect(agent.kinds()[0]).toBe('planner');
    expect(store.topics.all().map((t) => t.id)).toEqual(['fresh']);
    expect(
      tree()
        .catalogue()
        .filter((c) => c.kind === 'feature')
        .map((c) => c.id),
    ).toEqual(['fresh']);
    expect(tree().node('system')!.related).toEqual(['fresh']);
  });
});

describe('the old system page', () => {
  it('is handed to the system writer as old text when there is one', async () => {
    seedMapHere();
    await buildNotes(buildDeps(store, { run: stagedAgent().run }));
    const fresh = stagedAgent();
    tree().setStatus('system', 'stale', 5000);
    await buildNotes(buildDeps(store, { run: fresh.run }));
    const call = fresh.calls.find((c) => c.kind === 'system-final')!;
    expect(String(call.opts.messages[0].content)).toContain('<old-page>');
  });
});

describe('system page related', () => {
  it('lists every written topic of a map of 30, with no limit', async () => {
    store.close();
    const files = Array.from({ length: 30 }, (_, i) => `src/m${i}.ts`);
    store = newStore(':memory:', files);
    const topics = files.map((file, i) => ({ id: `t${i}`, file, importance: 3 }));
    const agent = stagedAgent({
      map: rawMap(topics),
      page: (id) =>
        [
          '# ' + id,
          '## Summary',
          `The ${id} topic. ${link('src/m0.ts', 1, 3)}`,
          '## How it works',
          `Steps. ${link('src/m0.ts', 2, 6)}`,
        ].join('\n'),
      system: () => ({ text: ['# Example', '## Purpose', `A service. ${link('src/m0.ts', 1, 3)}`].join('\n') }),
    });
    const r = await buildNotes(buildDeps(store, { run: agent.run }));
    expect(r.reason).toBe('finished');
    expect(tree().node('system')!.related).toHaveLength(30);
  });
});

describe('the settings page', () => {
  const withSettings = { ...rawMap(), settingsFiles: ['src/app.ts', 'src/deploy.ts'] };
  beforeEach(() => giveText(store));
  const SETTINGS_ORDER = [
    'planner',
    'page:app',
    'page:queue',
    'page:billing',
    'page:deploy',
    'page:extra',
    'settings-final',
    'system-final',
  ];

  it('is one more run of the pages pool, counted with the pages; the system page starts after every page', async () => {
    let settingsStarted!: () => void;
    const started = new Promise<void>((r) => (settingsStarted = r));
    const seen: BuildProgress[] = [];
    let behind = -1;
    const agent = stagedAgent({
      map: withSettings,
      onCall: async (c) => {
        if (c.kind === 'settings-final') settingsStarted();
        // The last page waits for the settings page to start: in a pool of two they run side by side, in a line one after the other would never end (the test then fails at the test timeout).
        if (c.kind === 'page' && c.id === 'extra') await started;
        if (c.kind === 'system-final') behind = agent.completed();
      },
    });
    const r = await buildNotes(
      buildDeps(store, { run: agent.run, pageConcurrency: 2, onProgress: (p) => seen.push(p) }),
    );
    expect(r.reason).toBe('finished');
    expect(agent.kinds().at(-1)).toBe('system-final');
    expect(agent.kinds()).toContain('settings-final');
    expect(behind).toBe(agent.kinds().length - 1); // every run before it had ended when the system page started
    expect(seen.map((p) => p.rows.find((x) => x.name === 'pages')?.total).filter((t) => t !== undefined)).toContain(6); // five pages and the settings run
    expect(r.stages.map((x) => x.name)).not.toContain('settings');
    expect(r.stages.find((x) => x.name === 'pages')!.steps).toBeGreaterThanOrEqual(12); // the settings run's two steps are in the pages stage
    expect(r.written).toContain('settings');
  });

  it('is redacted before it is stored: a secret in the hand-in is not in the page', async () => {
    const secret = SECRET_SHAPES.npmToken;
    const agent = stagedAgent({
      map: withSettings,
      settings: () => `The token setting is ${secret} by default and is read by the sender.`,
    });
    await buildNotes(buildDeps(store, { run: agent.run }));
    const text = tree().node('settings')!.text;
    expect(text).toContain('REDACTED');
    expect(text).not.toContain(secret.slice(-20));
  });

  it('is written after the pages and before the system page when the map names settings files, as a page under the system page', async () => {
    const agent = stagedAgent({ map: withSettings });
    const r = await buildNotes(buildDeps(store, { run: agent.run }));
    expect(r.reason).toBe('finished');
    expect(agent.kinds()).toEqual(SETTINGS_ORDER);
    expect(tree().node('settings')).toMatchObject({
      kind: 'feature',
      parent: 'system',
      status: 'ok',
      title: 'Settings and shared ways of working',
    });
    expect(tree().node('settings')!.text).toContain('## Setting: retry limit\nThe retry limit is read by the sender');
    expect(tree().node('settings')!.links).toEqual([
      { path: 'src/app.ts', start: 1, end: 3, section: '## Setting: retry limit' },
    ]);
    expect(tree().node('system')!.related).toContain('settings');
    expect(r.written).toContain('settings');
    expect(r.message).toBe('Wrote 5 pages. 5 of 5 topics have a page.');
    expect(r.stages.map((s) => s.name)).toEqual(['map', 'pages', 'system']);
    const call = agent.calls.find((c) => c.kind === 'settings-final')!;
    expect(Object.keys(call.opts.tools).sort()).toEqual(['read_range', 'submit_settings']); // the writing run: the trace run has the rest of the tools (tests/main/brain/understand/settings-trace.test.ts)
    expect(call.opts.tools.submit_settings.strict).toBe(true);
    expect(agent.calls.find((c) => c.kind === 'system-final')!.opts.tools.submit_system.strict).toBe(true);
    const msg = String(call.opts.messages[0].content);
    expect(msg).toContain('File: src/app.ts');
    expect(msg).toContain('File: src/deploy.ts');
    expect(msg).toContain('<map>');
    expect(String(agent.calls.at(-1)!.opts.messages[0].content)).toContain(
      '- settings: The settings and shared ways of working.',
    );
  });

  it('is skipped when the map names no settings file, and when none of them is indexed', async () => {
    const none = stagedAgent();
    await buildNotes(buildDeps(store, { run: none.run }));
    expect(none.kinds()).not.toContain('settings-final');
    expect(tree().node('settings')).toBeUndefined();
    store.close();
    store = newStore();
    const gone = stagedAgent({ map: { ...rawMap(), settingsFiles: ['config/missing.ts'] } });
    await buildNotes(buildDeps(store, { run: gone.run }));
    expect(gone.kinds()).toEqual(ORDER);
  });

  it('is part of the ready point and notes that have it are not written again, and survives a rebuild of a page', async () => {
    await buildNotes(buildDeps(store, { run: stagedAgent({ map: withSettings }).run }));
    const again = stagedAgent();
    expect((await buildNotes(buildDeps(store, { run: again.run }))).reason).toBe('nothing-to-do');
    expect(again.calls).toHaveLength(0);
    tree().setStatus('extra', 'stale', 5000);
    const rebuilt = stagedAgent();
    await buildNotes(buildDeps(store, { run: rebuilt.run }));
    expect(rebuilt.kinds()).toEqual(['page:extra', 'system-final']);
    expect(tree().node('settings')).toBeDefined();
  });

  it('is written again when it is stale, and the system page after it', async () => {
    await buildNotes(buildDeps(store, { run: stagedAgent({ map: withSettings }).run }));
    tree().setStatus('settings', 'stale', 5000);
    const agent = stagedAgent();
    await buildNotes(buildDeps(store, { run: agent.run }));
    expect(agent.kinds()).toEqual(['settings-final', 'system-final']);
    expect(tree().node('settings')!.status).toBe('ok');
    expect(String(agent.calls[0].opts.messages[0].content)).not.toContain('<old-page>'); // written again from the code, not from the earlier page
  });

  it('that fails to be handed in still finishes the build with the system page, tried again next build', async () => {
    const agent = stagedAgent({ map: withSettings, settings: () => null });
    const r = await buildNotes(buildDeps(store, { run: agent.run }));
    expect(r.reason).toBe('finished');
    expect(tree().node('settings')).toBeUndefined();
    expect(tree().node('system')).toBeDefined();
    expect(r.message).toContain(SETTINGS_NOT_WRITTEN);
    const retry = stagedAgent();
    await buildNotes(buildDeps(store, { run: retry.run }));
    expect(retry.kinds()).toEqual(['settings-final', 'system-final']);
    expect(tree().node('settings')).toBeDefined();
  });

  it('counts its code blocks with the pages and keeps them in the text', async () => {
    const agent = stagedAgent({ map: withSettings, settings: () => '```\nretries = 3\n```' });
    const r = await buildNotes(buildDeps(store, { run: agent.run }));
    expect(r.pageLosses.codeBlocks).toBe(1);
    expect(tree().node('settings')!.text).toContain('retries = 3');
  });
});

describe('the build result and progress', () => {
  it('holds, per stage, the wall-clock time, steps, tokens and estimated cost', async () => {
    const r = await buildNotes(buildDeps(store, { run: stagedAgent().run }));
    expect(r.stages.map((s) => s.name)).toEqual(['map', 'pages', 'system']);
    const by = Object.fromEntries(r.stages.map((s) => [s.name, s]));
    expect(by.map).toMatchObject({ steps: 2, inputTokens: 2 * STEP_IN, outputTokens: 2 * STEP_OUT });
    expect(by.map.costUsd).toBeCloseTo(2 * STEP_COST, 10);
    expect(by.pages).toMatchObject({ steps: 10, inputTokens: 10 * STEP_IN, outputTokens: 10 * STEP_OUT });
    expect(by.pages.costUsd).toBeCloseTo(10 * STEP_COST, 10);
    for (const s of r.stages) expect(Number.isFinite(s.ms) && s.ms >= 0).toBe(true);
    expect(r.stages.reduce((a, s) => a + s.costUsd, 0)).toBeCloseTo(r.spentUsd, 10);
    expect(r.steps).toBe(14);
    expect(r.spentUsd).toBeCloseTo(14 * STEP_COST, 10);
  });

  it('reports numbers only to the Project tab: the stage, pages written and planned, coverage, spend and cap', async () => {
    const seen: BuildProgress[] = [];
    await buildNotes(buildDeps(store, { run: stagedAgent().run, onProgress: (p) => seen.push(p) }));
    expect(seen.map((p) => p.stage).filter((s, i, a) => a.indexOf(s) === i)).toEqual([
      'map',
      'decisions',
      'pages',
      'system',
      'history',
    ]);
    const mid = seen.find((p) => p.pagesWritten === 2)!;
    expect(mid).toMatchObject({ stage: 'pages', pagesPlanned: 5 });
    expect(mid.coverage).toEqual({ claimed: expect.any(Number), total: expect.any(Number) });
    const last = seen.at(-1)!;
    expect(last).toMatchObject({ pagesWritten: 5, pagesPlanned: 5, written: 6, planned: 6 });
    expect(last.spentUsd).toBeGreaterThan(0);
    for (const p of seen) {
      for (const v of Object.values(p))
        expect(typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || typeof v === 'object').toBe(
          true,
        );
      expect(JSON.stringify(p)).not.toMatch(/Title|About|does its job/); // no topic or page text
    }
  });

  it('reports the pages done and to do while stale pages are rewritten', async () => {
    await buildNotes(buildDeps(store, { run: stagedAgent().run }));
    tree().setStatus('deploy', 'stale', 5000);
    tree().setStatus('extra', 'stale', 5000);
    const seen: Array<BuildProgress['refresh']> = [];
    await buildNotes(buildDeps(store, { run: stagedAgent().run, onProgress: (p) => seen.push(p.refresh) }));
    expect(seen.find(Boolean)).toMatchObject({ done: 0, total: 2 });
    expect(seen.filter(Boolean).at(-1)).toMatchObject({ done: 2, total: 2 });
  });
});

describe('the stages as rows', () => {
  const names = (p: BuildProgress): string[] => p.rows.map((r) => r.name);

  it('a first build lists the four stages as waiting from its first report, with history agreed', async () => {
    const seen: BuildProgress[] = [];
    await buildNotes(buildDeps(store, { run: stagedAgent().run, onProgress: (p) => seen.push(p) }));
    expect(names(seen[0])).toEqual(['map', 'decisions', 'pages', 'system']);
    expect(seen[0].rows[0].state).toBe('running');
    expect(seen[0].rows.slice(1).every((r) => r.state === 'waiting')).toBe(true);
    expect(seen[0]).toMatchObject({ ready: false, priced: true });
  });

  it('a first build reports estimated: true from its first report; a rebuild with a final overview, false', async () => {
    const first: BuildProgress[] = [];
    await buildNotes(buildDeps(store, { run: stagedAgent().run, onProgress: (p) => first.push(p) }));
    expect(first.length).toBeGreaterThan(0);
    expect(first.every((p) => p.estimated === true)).toBe(true);
    tree().setStatus('deploy', 'stale', 5000);
    const again: BuildProgress[] = [];
    await buildNotes(buildDeps(store, { run: stagedAgent().run, onProgress: (p) => again.push(p) }));
    expect(again.length).toBeGreaterThan(0);
    expect(again.every((p) => p.estimated === false)).toBe(true);
  });

  it('lists no decisions row when the provider has no extract model, even with the history agreed', async () => {
    const seen: BuildProgress[] = [];
    await buildNotes(
      buildDeps(store, {
        run: stagedAgent().run,
        llm: () => ({ provider: 'ollama', model: ' ', apiKey: 'test-key-value', pricing: 'known' }),
        currentProvider: () => 'ollama',
        onProgress: (p) => seen.push(p),
      }),
    );
    expect(names(seen[0])).toEqual(['map', 'pages', 'system']);
  });

  it('ends with the four done and ready from the overview on, and counts the pages queued', async () => {
    const seen: BuildProgress[] = [];
    await buildNotes(buildDeps(store, { run: stagedAgent().run, onProgress: (p) => seen.push(p) }));
    const last = seen.at(-1)!;
    for (const n of ['map', 'decisions', 'pages', 'system'] as const)
      expect(last.rows.find((r) => r.name === n)).toMatchObject({ state: 'done' });
    expect(last.rows.find((r) => r.name === 'map')).toMatchObject({ topics: 5 });
    expect(last.rows.find((r) => r.name === 'pages')).toMatchObject({ done: 5, total: 5 });
    expect(last.rows.filter((r) => r.state === 'running').map((r) => r.name)).toEqual(['history']);
    const firstReady = seen.findIndex((p) => p.ready);
    expect(firstReady).toBeGreaterThan(-1);
    expect(seen.slice(firstReady).every((p) => p.ready)).toBe(true);
    expect(seen.slice(0, firstReady).every((p) => p.stage !== 'history')).toBe(true);
    expect(seen.find((p) => p.stage === 'system' && !p.ready)).toBeDefined();
    const pages = seen.filter((p) => p.stage === 'pages').map((p) => p.rows.find((r) => r.name === 'pages')!.done);
    expect(pages).toContain(2);
    expect(Math.max(...(pages as number[]))).toBe(5);
  });

  it('a rebuild of one stale page with a final overview lists only the stages that start, and its pages row says 1 of 1', async () => {
    await buildNotes(buildDeps(store, { run: stagedAgent().run }));
    tree().setStatus('deploy', 'stale', 5000);
    const seen: BuildProgress[] = [];
    await buildNotes(buildDeps(store, { run: stagedAgent().run, onProgress: (p) => seen.push(p) }));
    expect(names(seen[0])).toEqual(['map']);
    // Pages and the overview appear once they start (a page rewritten makes the overview stale again, so it starts too).
    const pagesStarted = seen.findIndex((p) => p.rows.some((r) => r.name === 'pages'));
    expect(names(seen[pagesStarted])).toEqual(['map', 'decisions', 'pages']);
    expect(seen.at(-1)!.rows.find((r) => r.name === 'pages')).toMatchObject({ done: 1, total: 1 });
  });

  it('is ready when the build reaches the ready point without writing an overview', async () => {
    await buildNotes(buildDeps(store, { run: stagedAgent().run }));
    expect(store.meta.get('overview-final')).toBe('1');
    const seen: BuildProgress[] = [];
    const agent = stagedAgent();
    await buildNotes(
      buildDeps(store, { run: agent.run, consent: () => ({ on: true }), onProgress: (p) => seen.push(p) }),
    );
    expect(agent.kinds()).not.toContain('system-final');
    expect(seen.at(-1)!.ready).toBe(true);
  });

  it('drops rows that never started at the ready point: a continued build with all pages written has no pages row', async () => {
    await buildNotes(buildDeps(store, { run: stagedAgent().run }));
    store.meta.set('overview-final', '0');
    const seen: BuildProgress[] = [];
    await buildNotes(buildDeps(store, { run: stagedAgent().run, onProgress: (p) => seen.push(p) }));
    expect(seen[0].rows.find((r) => r.name === 'pages')).toMatchObject({ state: 'waiting' });
    const firstReady = seen.findIndex((p) => p.ready);
    expect(firstReady).toBeGreaterThan(-1);
    for (const p of seen.slice(firstReady)) {
      expect(p.rows.some((r) => r.state === 'waiting')).toBe(false);
      expect(names(p)).not.toContain('pages');
    }
    expect(seen.at(-1)!.rows.find((r) => r.name === 'system')).toMatchObject({ state: 'done' });
  });

  it('gives a failed overview no row and no tick, and the project is ready all the same', async () => {
    const seen: BuildProgress[] = [];
    await buildNotes(
      buildDeps(store, { run: stagedAgent({ system: () => null }).run, onProgress: (p) => seen.push(p) }),
    );
    const firstReady = seen.findIndex((p) => p.ready);
    expect(firstReady).toBeGreaterThan(-1);
    for (const p of seen.slice(firstReady)) expect(names(p)).not.toContain('system');
    expect(seen.at(-1)!.ready).toBe(true);
    expect(seen.some((p) => p.rows.some((r) => r.name === 'system' && r.state === 'running'))).toBe(true);
  });

  it('says the cost is not priced for a provider with free or unknown pricing, and priced for a known one', async () => {
    for (const [pricing, priced] of [
      ['free', false],
      ['unknown', false],
      ['known', true],
    ] as const) {
      const s = newStore();
      try {
        const seen: BuildProgress[] = [];
        await buildNotes(
          buildDeps(s, {
            run: stagedAgent().run,
            llm: () => ({ provider: 'anthropic', model: 'm', apiKey: 'test-key-value', pricing }),
            onProgress: (p) => seen.push(p),
          }),
        );
        expect(seen.length).toBeGreaterThan(0);
        expect(seen.every((p) => p.priced === priced)).toBe(true);
      } finally {
        s.close();
      }
    }
  });

  it('counts a page that failed in the pages row: five queued, one failed, done 5 of 5', async () => {
    const seen: BuildProgress[] = [];
    await buildNotes(
      buildDeps(store, {
        run: stagedAgent({ page: (id) => (id === 'billing' ? null : pageText(id)) }).run,
        onProgress: (p) => seen.push(p),
      }),
    );
    expect(store.topics.get('billing')!.status).toBe('failed');
    expect(seen.at(-1)!.rows.find((r) => r.name === 'pages')).toMatchObject({ state: 'done', done: 5, total: 5 });
  });
});

describe('consent and stop rules hold in every stage', () => {
  it.each(['planner', 'page'] as const)(
    'makes no further model call once consent is turned off during the %s stage',
    async (kind) => {
      let on = true;
      const agent = stagedAgent({ afterStep: (c) => c.kind === kind && (on = false) });
      const r = await buildNotes(buildDeps(store, { run: agent.run, consent: () => ({ on }) }));
      expect(r.reason).toBe('consent');
      const at = agent.kinds().findIndex((k) => k.startsWith(kind));
      expect(agent.calls).toHaveLength(at + 1);
    },
  );

  it('makes no model call at all without consent', async () => {
    const run = vi.fn(stagedAgent().run);
    expect((await buildNotes(buildDeps(store, { run, consent: () => ({ on: false }) }))).reason).toBe('consent');
    expect((await buildNotes(buildDeps(store, { run, consent: () => null }))).reason).toBe('consent');
    expect(run).not.toHaveBeenCalled();
  });

  it('counts the spend of every stage and stops nothing for it: the whole build runs', async () => {
    const agent = stagedAgent();
    const r = await buildNotes(buildDeps(store, { run: agent.run }));
    expect(r.reason).toBe('finished');
    expect(agent.kinds()).toEqual(ORDER);
    expect(r.spentUsd).toBeCloseTo(14 * STEP_COST, 10);
  });

  it('sends no temperature to the provider seam', async () => {
    const agent = stagedAgent();
    await buildNotes(buildDeps(store, { run: agent.run }));
    for (const c of agent.calls) {
      expect(c.opts).not.toHaveProperty('temperature');
      expect(
        JSON.stringify({ ...c.opts, signal: undefined, onStep: undefined, tools: Object.keys(c.opts.tools) }),
      ).not.toContain('temperature');
    }
  });

  it('stops for any reason with everything stored kept, and says how many topics have a page', async () => {
    let meeting = false;
    const agent = stagedAgent({ afterStep: (c) => c.kind === 'page' && c.id === 'queue' && (meeting = true) });
    const r = await buildNotes(buildDeps(store, { run: agent.run, meetingActive: () => meeting }));
    expect(r.reason).toBe('meeting');
    expect(r.message).toBe('A meeting started. Continue preparing when it ends. 2 of 5 topics have a page.');
    expect(
      store.topics
        .all()
        .filter((t) => t.status === 'written')
        .map((t) => t.id),
    ).toEqual(['app', 'queue']);
    expect(tree().node('queue')).toBeDefined();
  });

  it('keeps every other topic when the map cannot be made, and says so in a fixed sentence', async () => {
    const agent = stagedAgent({ map: { systemPicture: 'x', topics: [] } });
    const r = await buildNotes(buildDeps(store, { run: agent.run }));
    expect(r.reason).toBe('error');
    expect(r.message).toBe(MAP_FAILED);
    expect(agent.kinds()).toEqual(['planner']);
  });
});

describe('an update whose planner hand-in has nothing valid', () => {
  it('goes on: the new file is placed by the app, the drops are reported, and the file is not offered to the planner again', async () => {
    await buildNotes(buildDeps(store, { run: stagedAgent().run }));
    store.meta.set('map-seen', '[]');
    // A file that no topic owns yet.
    store.fileTable.replaceFileIndex({
      path: '/p/src/fresh.ts',
      rel: 'src/fresh.ts',
      lang: 'typescript',
      role: 'code',
      method: 'regex',
      lines: 20,
      pathTokens: 'src/fresh.ts',
      symbolTokens: '',
      symbols: [],
      imports: [],
    });

    const agent = stagedAgent({ map: rawMap([{ id: 'queue', file: 'src/junk.ts', importance: 3 }]) });
    const r = await buildNotes(buildDeps(store, { run: agent.run }));
    expect(r.reason).toBe('finished');
    expect(agent.kinds()[0]).toBe('planner');
    expect(r.mapDropped).toEqual([{ id: 'queue', reason: 'duplicate-id' }]);
    expect(store.topics.topicsOfFile('src/fresh.ts').length).toBeGreaterThan(0);

    const again = stagedAgent();
    await buildNotes(buildDeps(store, { run: again.run }));
    expect(again.kinds()).not.toContain('planner');
  });

  it('still ends the build when the very first map cannot be made', async () => {
    const agent = stagedAgent({ map: { systemPicture: 'x', topics: [] } });
    const r = await buildNotes(buildDeps(store, { run: agent.run }));
    expect(r.reason).toBe('error');
    expect(r.message).toBe(MAP_FAILED);
  });
});

describe('finished notes', () => {
  it('keeps a run record for every page, and the next build has nothing to do and asks no model', async () => {
    await buildNotes(buildDeps(store, { run: stagedAgent().run }));
    for (const t of TOPICS) expect(store.meta.get(`page-run:${t.id}`)).toMatch(/"pageLimit":\d+/);
    const again = stagedAgent();
    expect((await buildNotes(buildDeps(store, { run: again.run }))).reason).toBe('nothing-to-do');
    expect(again.calls).toHaveLength(0);
  });
});

describe('the result after a provider error', () => {
  it('says how many topics have a page when a map exists', async () => {
    const inner = stagedAgent();
    const r = await buildNotes(
      buildDeps(store, {
        run: async (o) => {
          if (o.tools.submit_page) throw Object.assign(new Error('secret provider words'), { statusCode: 401 });
          return inner.run(o);
        },
      }),
    );
    expect(r.reason).toBe('error');
    expect(r.message).toMatch(/\. 0 of 5 topics have a page\.$/);
    expect(r.message).not.toContain('secret provider words');
  });
});

describe('the system page title', () => {
  it('is the project name, redacted before it is cut, so a secret straddling the cut leaves no part', async () => {
    const secret = SECRET_SHAPES.npmToken;
    const long = `${'T'.repeat(105)} ${secret} tail`;
    await buildNotes({ ...buildDeps(store, { run: stagedAgent().run }), projectName: long });
    const title = tree().node('system')!.title;
    expect(title.startsWith('TTTT')).toBe(true);
    expect(title).not.toContain('npm_');
    expect(title.length).toBeLessThanOrEqual(120);
  });

  it('is the name of the project when it has no secret in it', async () => {
    await buildNotes(buildDeps(store, { run: stagedAgent().run }));
    expect(tree().node('system')!.title).toBe('example');
  });
});
