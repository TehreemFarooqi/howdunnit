import { describe, expect, it, vi } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { retrieve } from '../../../../src/main/brain/retrieve/retrieve';
import { isWhyQuestion } from '../../../../src/main/brain/retrieve/why';
import type { DocKind } from '../../../../src/main/brain/types';

describe('isWhyQuestion', () => {
  it.each([
    'why do we use sqlite',
    'what was the reason for the worker',
    "how come it's not a watcher",
    'did we try electron-store before',
    'why not just use docs',
    'what made us choose Flux',
    'what decisions did we make about the queue',
    'was that decision recorded',
    'the decision log for billing',
  ])('is true for %s', (q) => expect(isWhyQuestion(q)).toBe(true));
  it.each([
    'how does indexing work',
    'where is the key stored',
    'what does askQuestion return',
    'walk me through the meeting flow',
  ])('is false for %s', (q) => expect(isWhyQuestion(q)).toBe(false));
  // KNOWN false positive, accepted: "decision" appears as a code term here, so the question reads as a why question and
  // costs one extra history lane run. Missing a real "what decisions did we make" question would cost more.
  it('is true for "walk me through the decision tree code" (known false positive, accepted)', () => {
    expect(isWhyQuestion('walk me through the decision tree code')).toBe(true);
  });
});

describe('isWhyQuestion: present-tense "how does X decide"', () => {
  it.each([
    'How does the lookup decide whether to search history?',
    'How does the licence check in CI decide whether a dependency is acceptable?',
    'How is the decision made?',
    '  how are decisions recorded',
  ])('is false for %s', (q) => expect(isWhyQuestion(q)).toBe(false));
  it.each([
    'How did we decide on SQLite?',
    'Why did we decide to drop embeddings?',
    'What made us decide to use a mirror?',
    'What was the reason for X?',
    'how come it does Y',
    'How does it work and why did we choose it?',
  ])('is true for %s', (q) => expect(isWhyQuestion(q)).toBe(true));
});

describe('retrieve lanes', () => {
  const setup = (): { s: Store; searched: DocKind[][] } => {
    const s = new Store(':memory:');
    s.docs.replaceSource('/p/a.ts', [
      { kind: 'code', source: '/p/a.ts', locator: 'L1-3', ts: 1, text: 'File: a.ts\nqueue worker runs jobs' },
    ]);
    s.docs.replaceSource('/c/s.jsonl', [
      { kind: 'message', source: '/c/s.jsonl', locator: 's#1', ts: 2, text: 'we picked a queue worker for jobs' },
    ]);
    s.docs.replaceSource('git', [
      {
        kind: 'commit',
        source: 'git',
        locator: 'abcdef1234',
        ts: 3,
        text: 'Commit abcdef1 (2026-01-01): queue worker for jobs',
      },
    ]);
    const searched: DocKind[][] = [];
    const real = s.docs.search.bind(s.docs);
    vi.spyOn(s.docs, 'search').mockImplementation((m, k, kinds) => {
      searched.push(kinds ?? []);
      return real(m, k, kinds);
    });
    // The history is searched by a read of its own.
    const ranked = s.lookup.ranked.bind(s.lookup);
    vi.spyOn(s.lookup, 'ranked').mockImplementation((m, kinds, limit) => {
      searched.push(kinds as DocKind[]);
      return ranked(m, kinds, limit);
    });
    return { s, searched };
  };

  it('searches no history kind for a how question, and returns code only', () => {
    const { s, searched } = setup();
    const hits = retrieve(s, 'how does the queue worker run jobs', 10);
    expect(searched.flat().some((k) => ['message', 'action', 'summary', 'title', 'commit', 'memory'].includes(k))).toBe(
      false,
    );
    expect(hits.map((h) => h.kind)).toEqual(['code']);
    s.close();
  });

  it('runs the history lane for a why question, commits included', () => {
    const { s, searched } = setup();
    const hits = retrieve(s, 'why a queue worker for jobs', 10);
    expect(searched.flat()).toEqual(expect.arrayContaining(['message', 'commit', 'memory', 'code']));
    expect(hits.map((h) => h.kind).sort()).toEqual(['code', 'commit', 'message']);
    s.close();
  });
});
