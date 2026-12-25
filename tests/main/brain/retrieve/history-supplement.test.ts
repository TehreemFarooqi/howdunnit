import { afterEach, describe, expect, it } from 'vitest';
import { decisionLabeller, prepareAsk } from '../../../../src/main/brain/answer/pipeline';
import { Store } from '../../../../src/main/brain/index/store';
import {
  ANSWER_KINDS,
  MAX_HITS,
  SUPPLEMENT_BUDGET_CHARS,
  SUPPLEMENT_DECISION_SHARE_CHARS,
  SUPPLEMENT_HISTORY_SHARE_CHARS,
  buildEvidence,
} from '../../../../src/main/brain/retrieve/evidence';
import { lookupNotes } from '../../../../src/main/brain/retrieve/notes';
import {
  SUPPLEMENT_DECISIONS,
  SUPPLEMENT_HISTORY_HITS,
  historySupplement,
  retrieve,
} from '../../../../src/main/brain/retrieve/retrieve';
import { recomputeStatuses, type Decision } from '../../../../src/main/brain/understand/decisions';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { decisionRecord } from '../../../helpers/decision-mining';

const T = Date.UTC(2026, 0, 10, 12, 0, 0);
const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const stores: Store[] = [];
afterEach(() => {
  while (stores.length) stores.pop()!.close();
});

const decision = (over: Partial<Decision> = {}): Decision =>
  decisionRecord({
    episode: 'disc:s:1',
    title: 'Gate the nightly check on the feed',
    statement: 'The nightly check runs only when the feed is fresh.',
    reason: 'Stale feeds made it fail.',
    alternatives: [],
    anchors: [],
    evidence: [],
    ...over,
  });

function project(): Store {
  const s = new Store(':memory:');
  stores.push(s);
  s.docs.replaceSource('/p/src/check.ts', [
    {
      kind: 'code',
      source: '/p/src/check.ts',
      locator: 'L1-3',
      ts: T,
      text: 'File: src/check.ts (lines 1-3)\nexport function nightlyCheck() { return feed; }',
    },
  ]);
  return s;
}
const ask = (s: Store, question: string, notes = false) =>
  prepareAsk(s, {
    projectDir: '/p',
    question,
    model: 'm',
    maxTokens: 500,
    nativeCitations: true,
    ...(notes ? { notes: {} } : {}),
  });
const titles = (r: ReturnType<typeof ask>): string[] => r.evidence.documents.map((d) => d.title);
const plain = (s: Store, q: string) =>
  buildEvidence(retrieve(s, q, MAX_HITS, { kinds: ANSWER_KINDS }), {
    projectDir: '/p',
    sessionTitle: () => undefined,
    decision: decisionLabeller(s),
  });

describe('history supplement for a question that is not a why question', () => {
  it('adds the commit that answers it, and sends no repository code', () => {
    const s = project();
    s.docs.replaceSource('git', [
      {
        kind: 'commit',
        source: 'git',
        locator: SHA,
        ts: T,
        text: `Commit ${SHA.slice(0, 7)} (2026-01-10): gate the nightly check on the feed`,
      },
    ]);
    const q = 'Was the nightly check ever gated on the feed?';
    const before = plain(s, q);
    expect(before.documents.some((d) => d.title.startsWith('Commit'))).toBe(false);
    const r = ask(s, q);
    expect(titles(r)).toContain(`Commit ${SHA.slice(0, 7)}`);
    expect(r.evidence.documents.some((d) => d.kind === 'code')).toBe(false);
    expect(r.evidence.documents.slice(0, before.documents.length)).toEqual(before.documents);
    const commit = r.evidence.documents.find((d) => d.title.startsWith('Commit'))!;
    expect(commit.blocks[0].text).toMatch(/^\[git history, commit a1b2c3d, 2026-01-10\]/);
  });

  it('gives identical documents when history has no match', () => {
    const s = project();
    s.docs.replaceSource('git', [
      {
        kind: 'commit',
        source: 'git',
        locator: SHA,
        ts: T,
        text: `Commit ${SHA.slice(0, 7)} (2026-01-10): rename zebra module`,
      },
    ]);
    const q = 'How does the nightly check read the feed?';
    expect(ask(s, q).evidence).toEqual(plain(s, q));
    expect(historySupplement(s, q, ANSWER_KINDS)).toEqual([]);
  });

  it('is empty for a why question, whose history lane is retrieve', () => {
    const s = project();
    s.docs.replaceSource('git', [
      {
        kind: 'commit',
        source: 'git',
        locator: SHA,
        ts: T,
        text: `Commit ${SHA.slice(0, 7)} (2026-01-10): gate the nightly check on the feed`,
      },
    ]);
    const q = 'Why is the nightly check gated on the feed?';
    expect(historySupplement(s, q, ANSWER_KINDS)).toEqual([]);
    expect(ask(s, q).evidence).toEqual(plain(s, q));
  });

  it('adds at most 3 decision records and 4 raw history hits', async () => {
    const s = project();
    for (let i = 0; i < 6; i++)
      s.decisions.putDecisions({ id: `disc:s:${i}`, hash: `h${i}`, files: [] }, [
        decision({ id: `d${i}`, episode: `disc:s:${i}`, title: `Gate the nightly check on the feed ${i}` }),
      ]);
    await recomputeStatuses(s, { prune: false });
    s.docs.replaceSource(
      'git',
      Array.from({ length: 7 }, (_, i) => ({
        kind: 'commit' as const,
        source: 'git',
        locator: `${i}`.repeat(40),
        ts: T + i,
        text: `Commit ${i}${i}${i}${i}${i}${i}${i} (2026-01-10): nightly check feed variant ${i}`,
      })),
    );
    const q = 'nightly check feed variant gate';
    const sup = historySupplement(s, q, ANSWER_KINDS);
    expect(sup.filter((h) => h.kind === 'decision')).toHaveLength(SUPPLEMENT_DECISIONS);
    expect(sup.filter((h) => h.kind !== 'decision')).toHaveLength(SUPPLEMENT_HISTORY_HITS);
    expect([SUPPLEMENT_DECISIONS, SUPPLEMENT_HISTORY_HITS]).toEqual([3, 4]);
    const r = ask(s, q);
    expect(r.evidence.documents.filter((d) => d.title.startsWith('Decision record'))).toHaveLength(3);
    expect(r.evidence.documents.filter((d) => d.title.startsWith('Commit'))).toHaveLength(4);
  });

  it('respects the extra budget: a long hit is sent as an excerpt and no slot is lost', () => {
    const s = project();
    const big = `Commit bbbbbbb (2026-01-10): nightly feed ${'x '.repeat(SUPPLEMENT_BUDGET_CHARS)}`;
    s.docs.replaceSource('git', [
      { kind: 'commit', source: 'git', locator: 'b'.repeat(40), ts: T + 2, text: big },
      {
        kind: 'commit',
        source: 'git',
        locator: 'c'.repeat(40),
        ts: T + 1,
        text: 'Commit ccccccc (2026-01-10): nightly feed small',
      },
    ]);
    const r = ask(s, 'nightly feed');
    const commits = r.evidence.documents.filter((d) => d.title.startsWith('Commit'));
    expect(commits.map((d) => d.title).sort()).toEqual(['Commit bbbbbbb', 'Commit ccccccc']);
    const extra = commits.flatMap((d) => d.blocks).reduce((a, b) => a + b.text.length, 0);
    expect(extra).toBeLessThanOrEqual(SUPPLEMENT_BUDGET_CHARS);
  });

  it('keeps the shares of all slots within the extra budget', () => {
    expect(
      SUPPLEMENT_DECISIONS * SUPPLEMENT_DECISION_SHARE_CHARS + SUPPLEMENT_HISTORY_HITS * SUPPLEMENT_HISTORY_SHARE_CHARS,
    ).toBeLessThanOrEqual(SUPPLEMENT_BUDGET_CHARS);
  });

  it('does not add text that is already in the documents', () => {
    const s = project();
    s.docs.replaceSource('git', [
      {
        kind: 'commit',
        source: 'git',
        locator: SHA,
        ts: T,
        text: `Commit ${SHA.slice(0, 7)} (2026-01-10): gate the nightly check on the feed`,
      },
    ]);
    const hit = historySupplement(s, 'nightly check feed gate', ANSWER_KINDS)[0];
    const o = { projectDir: '/p', sessionTitle: () => undefined };
    const once = buildEvidence([hit], o);
    expect(buildEvidence([hit], { ...o, supplement: [hit, hit] })).toEqual(once);
    const twice = buildEvidence([], { ...o, supplement: [hit, { ...hit, locator: 'other' }] });
    expect(twice.documents.flatMap((d) => d.blocks)).toHaveLength(1);
  });

  it('adds a superseded decision record only for a question about the past', async () => {
    const s = project();
    s.decisions.putDecisions({ id: 'disc:s:1', hash: 'h1', files: [] }, [
      decision({
        id: 'old',
        episode: 'disc:s:1',
        title: 'Retry the feed fetch',
        statement: 'Retry the feed fetch three times.',
      }),
    ]);
    s.decisions.putDecisions({ id: 'disc:s:2', hash: 'h2', files: [] }, [
      decision({
        id: 'new',
        episode: 'disc:s:2',
        title: 'Retry the feed fetch once',
        statement: 'Retry the feed fetch once.',
      }),
    ]);
    await recomputeStatuses(s, { prune: false });
    s.decisions.setDecisionState('old', {
      status: 'superseded',
      statusNote: null,
      supersededBy: 'new',
      replaces: null,
    });
    expect(s.decisions.get('old')?.status).toBe('superseded');
    const now = historySupplement(s, 'Does the feed fetch retry?', ANSWER_KINDS).map((h) => h.locator);
    expect(now).toContain('new');
    expect(now).not.toContain('old');
    const past = historySupplement(s, 'Did the feed fetch retry before?', ANSWER_KINDS).map((h) => h.locator);
    expect(past).toContain('old');
  });

  it('reaches the model with history alone, and a question with no match anywhere is still NOT_FOUND locally', () => {
    const s = new Store(':memory:');
    stores.push(s);
    s.docs.replaceSource('git', [
      {
        kind: 'commit',
        source: 'git',
        locator: SHA,
        ts: T,
        text: `Commit ${SHA.slice(0, 7)} (2026-01-10): drop the fuzzer harness`,
      },
    ]);
    const q = 'Was the fuzzer harness ever dropped?';
    for (const notes of [false, true]) {
      if (notes)
        new NoteTree(s).put({
          id: 'system',
          kind: 'system',
          parent: null,
          title: 'Overview',
          text: '## What it is\nA tool.',
          links: [],
          related: [],
          status: 'ok',
          model: 'm',
        });
      const hit = ask(s, q, notes);
      expect(hit.request).not.toBeNull();
      expect(titles(hit)).toContain(notes ? "From the project's history" : `Commit ${SHA.slice(0, 7)}`);
      expect(hit.trace.historyHits).toBe(1);
    }
    expect(ask(s, 'zebra xylophone quartz').request).toBeNull();
    expect(lookupNotes(s, 'zebra xylophone quartz', { kinds: ANSWER_KINDS }).supplement).toEqual([]);
  });
});
