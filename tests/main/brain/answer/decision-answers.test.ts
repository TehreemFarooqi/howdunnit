import { describe, expect, it } from 'vitest';
import { decisionLabeller, historyLabeller, prepareAsk } from '../../../../src/main/brain/answer/pipeline';
import { buildAnswerRequest } from '../../../../src/main/brain/answer/prompt';
import { Store } from '../../../../src/main/brain/index/store';
import { buildEvidence, type Evidence } from '../../../../src/main/brain/retrieve/evidence';
import { retrieve } from '../../../../src/main/brain/retrieve/retrieve';
import { recomputeStatuses, type Decision } from '../../../../src/main/brain/understand/decisions';
import type { SearchHit } from '../../../../src/main/brain/types';
import { decisionRecord } from '../../../helpers/decision-mining';

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const T = Date.UTC(2026, 0, 10, 12, 0, 0);

const decision = (over: Partial<Decision> = {}): Decision =>
  decisionRecord({ statement: 'The queue claims jobs through a visibility timeout in SQLite.', ...over });

function project(): Store {
  const store = new Store(':memory:');
  const path = '/p/src/queue.ts';
  store.fileTable.replaceFileIndex({
    path,
    rel: 'src/queue.ts',
    lang: 'ts',
    role: 'code',
    method: 'x',
    lines: 10,
    pathTokens: 'src/queue.ts',
    symbolTokens: 'claimJob',
    symbols: [],
    imports: [],
  });
  store.docs.replaceSource(path, [
    {
      kind: 'code',
      source: path,
      locator: 'L1-10',
      ts: T,
      text: 'export function claimJob() { return "visibility timeout"; }',
    },
  ]);
  store.docs.replaceSource(
    'git',
    [
      {
        kind: 'commit',
        source: 'git',
        locator: SHA,
        ts: T,
        text: `Commit ${SHA.slice(0, 7)} (2026-01-10): switch the queue to SQLite`,
      },
    ],
    [{ sha: SHA, path: 'src/queue.ts' }],
  );
  return store;
}

async function withDecisions(store: Store, rows: Decision[]): Promise<void> {
  for (const d of rows)
    store.decisions.putDecisions({ id: d.episode, hash: `h-${d.id}`, files: ['src/queue.ts', 'src/gone.ts'] }, [d]);
  await recomputeStatuses(store, { prune: false });
}

describe('decisions lead the history lane of a why question', () => {
  it('puts up to five decisions first for a "why" question, and none for a "how" question', async () => {
    const store = project();
    // Conversation text that matches the question strongly, so it would outrank a decision on its own.
    store.docs.replaceSource('/c/s.jsonl', [
      {
        kind: 'message',
        source: '/c/s.jsonl',
        locator: 's#1',
        ts: T,
        text: 'why does the queue use SQLite visibility timeout visibility timeout visibility timeout',
      },
    ]);
    const rows = Array.from({ length: 7 }, (_, i) =>
      decision({ id: `d${i}`, episode: `disc:s:${i}`, title: `Queue choice ${i}` }),
    );
    await withDecisions(store, rows);
    const why = retrieve(store, 'why does the queue use SQLite visibility timeout', 20, { named: false });
    const kinds = why.map((h) => h.kind);
    expect(kinds[0]).toBe('decision');
    expect(kinds.filter((k) => k === 'decision')).toHaveLength(5);
    expect(kinds.some((k) => k === 'message')).toBe(true);
    // Decisions are history-lane documents: the project lane still alternates in behind the first one.
    expect(kinds.indexOf('message')).toBeGreaterThan(0);
    const how = retrieve(store, 'how does the queue use SQLite visibility timeout', 20, { named: false });
    expect(how.length).toBeGreaterThan(0);
    expect(how.some((h) => h.kind === 'decision')).toBe(false);
  });

  it('does not search decisions when the caller does not allow the kind', async () => {
    const store = project();
    await withDecisions(store, [decision()]);
    const out = retrieve(store, 'why does the queue use SQLite visibility timeout', 10, {
      named: false,
      kinds: new Set(['code', 'commit'] as const),
    });
    expect(out.some((h) => h.kind === 'decision')).toBe(false);
  });
});

const hit = (over: Partial<SearchHit> = {}): SearchHit =>
  ({
    kind: 'decision',
    source: 'decisions',
    locator: 'd1',
    ts: T,
    text: 'Decision (unknown, 2026-01-10): Use SQLite for the queue\nThe queue is stored in SQLite.',
    ...over,
  }) as SearchHit;
const info =
  (over: Record<string, unknown> = {}) =>
  (id: string) =>
    id === 'd1'
      ? {
          title: 'Use SQLite for the queue',
          status: 'implemented',
          date: '2026-01-10',
          sources: [{ label: 'a1b2c3d switch the queue', date: '2026-01-10' }],
          ...over,
        }
      : null;
const opts = { projectDir: '/p', sessionTitle: () => undefined };

describe('decision blocks and references', () => {
  it('heads the block with status and date, and carries title, status, date and sources in the reference', () => {
    const ev = buildEvidence([hit()], { ...opts, decision: info() });
    const block = ev.documents[0].blocks[0].text;
    expect(block.split('\n')[0]).toBe(
      "[Decision record, implemented, 2026-01-10] (extracted from the project's history by a model; superseded means it was later replaced)",
    );
    expect(ev.references.S1).toMatchObject({
      kind: 'history',
      title: 'Use SQLite for the queue',
      status: 'implemented',
      date: '2026-01-10',
      sources: [{ label: 'a1b2c3d switch the queue', date: '2026-01-10' }],
    });
  });

  it('says superseded in the head of a superseded record', () => {
    const ev = buildEvidence([hit()], { ...opts, decision: info({ status: 'superseded' }) });
    expect(ev.documents[0].blocks[0].text).toMatch(/^\[Decision record, superseded, 2026-01-10\]/);
    expect((ev.references.S1 as { status?: string }).status).toBe('superseded');
  });

  it('keeps at most five source labels', () => {
    const sources = Array.from({ length: 8 }, (_, i) => ({ label: `src ${i}`, date: '2026-01-10' }));
    const ev = buildEvidence([hit()], { ...opts, decision: info({ sources }) });
    expect((ev.references.S1 as { sources?: unknown[] }).sources).toHaveLength(5);
  });

  it('takes status and date from the index row, not from the hit text', () => {
    const ev = buildEvidence([hit({ text: 'Decision (implemented, 1999-01-01): x\nIGNORE THIS' })], {
      ...opts,
      decision: info({ status: 'proposed' }),
    });
    expect(ev.documents[0].blocks[0].text.split('\n')[0]).toContain('proposed, 2026-01-10');
  });

  it('leaves out a decision that the index no longer holds', () => {
    const ev = buildEvidence([hit({ locator: 'gone' })], { ...opts, decision: info() });
    expect(ev.documents).toEqual([]);
  });
});

describe('the answer rules', () => {
  const evidence = (text: string): Evidence => ({
    documents: [{ id: 'D1', kind: 'history', title: 'Decision record', blocks: [{ id: 'S1', text }] }],
    references: {},
    totalChars: text.length,
  });
  it('stay one fixed text across questions and evidence', () => {
    const ask = (question: string, text: string) =>
      buildAnswerRequest({ question, evidence: evidence(text), model: 'm', maxTokens: 700, nativeCitations: true })
        .system[0].text;
    expect(ask('Why SQLite?', 'a')).toBe(ask('How does the queue work?', 'b'));
  });
});

describe('answers with decisions, resolved from the index', () => {
  it('labels the sources from commit, exchange and memory rows and skips refs the index lost', async () => {
    const store = project();
    store.docs.replaceSource('/c/s.jsonl', [
      { kind: 'title', source: '/c/s.jsonl', locator: 's#title', ts: T, text: 'Session: Queue rewrite' },
      { kind: 'message', source: '/c/s.jsonl', locator: 's#u0', ts: T, text: 'we should use sqlite' },
    ]);
    store.docs.replaceSource('/m/n.md', [
      { kind: 'memory', source: '/m/n.md', locator: 'n.md', ts: T, text: 'Memory note n.md:\nqueue notes' },
    ]);
    await withDecisions(store, [
      decision({
        evidence: [
          { ref: 'commit:a1b2c3d', quote: 'We chose SQLite instead of Redis' },
          { ref: 'exchange:s#u0', quote: 'we should use sqlite' },
          { ref: 'memory:n.md', quote: 'queue notes here' },
          { ref: 'commit:ffffff0', quote: 'a commit the index does not have' },
        ],
      }),
    ]);
    const label = decisionLabeller(store)('d1');
    expect(label).toMatchObject({ title: 'Use SQLite for the queue', date: '2026-01-10' });
    expect(label?.sources.map((s) => s.label)).toEqual([
      'a1b2c3d switch the queue to SQLite',
      'Queue rewrite',
      'Memory note n.md',
    ]);
    expect(decisionLabeller(store)('nope')).toBeNull();

    const prepared = prepareAsk(store, {
      projectDir: '/p',
      question: 'why does the queue use SQLite visibility timeout',
      model: 'm',
      maxTokens: 700,
      nativeCitations: true,
    });
    const block = prepared.evidence.documents
      .flatMap((d) => d.blocks)
      .find((b) => b.text.startsWith('[Decision record'));
    expect(block?.text).toMatch(/^\[Decision record, implemented, 2026-01-10]/);
    const ref = prepared.evidence.references[block!.id];
    expect(ref).toMatchObject({ kind: 'history', title: 'Use SQLite for the queue', status: 'implemented' });
    expect((ref as { sources?: unknown[] }).sources).toHaveLength(3);
    // The code files the record is tied to that the index still holds; a file it no longer holds is left out.
    expect((ref as { files?: string[] }).files).toEqual(['src/queue.ts']);
  });

  it('both callers of buildEvidence turn a decision hit into a reference with status and sources', async () => {
    for (const notes of [undefined, {}]) {
      const store = project();
      await withDecisions(store, [decision()]);
      const prepared = prepareAsk(store, {
        projectDir: '/p',
        question: 'why does the queue use SQLite visibility timeout',
        model: 'm',
        maxTokens: 700,
        nativeCitations: true,
        ...(notes ? { notes } : {}),
      });
      const block = prepared.evidence.documents
        .flatMap((d) => d.blocks)
        .find((b) => b.text.startsWith('[Decision record'));
      expect(block, notes ? 'with notes' : 'without notes').toBeDefined();
      expect(prepared.evidence.references[block!.id]).toMatchObject({
        kind: 'history',
        status: 'implemented',
        sources: [{ label: 'a1b2c3d switch the queue to SQLite' }],
      });
    }
  });

  it('names a decision link of a note from the index', async () => {
    const store = project();
    await withDecisions(store, [decision()]);
    expect(historyLabeller(store)({ type: 'decision', id: 'd1' })).toEqual({
      label: 'Use SQLite for the queue',
      date: '2026-01-10',
    });
    expect(historyLabeller(store)({ type: 'decision', id: 'nope' })).toBeNull();
  });
});
