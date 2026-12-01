import { describe, expect, it } from 'vitest';
import {
  SUPPLEMENT_BUDGET_CHARS,
  buildEvidence,
  type DecisionInfo,
} from '../../../../src/main/brain/retrieve/evidence';
import type { SearchHit } from '../../../../src/main/brain/types';

const T = Date.UTC(2026, 0, 10, 12, 0, 0);
const COMMIT_HEAD = (sha: string): string =>
  `[git history, commit ${sha.slice(0, 7)}, 2026-01-10] (what was committed then; it may no longer be true)\n`;
const DECISION_HEAD =
  "[Decision record, active, 2026-01-09] (extracted from the project's history by a model; superseded means it was later replaced)\n";

let n = 0;
const hit = (kind: SearchHit['kind'], locator: string, text: string, source = 'git'): SearchHit => ({
  id: ++n,
  score: 1,
  kind,
  source,
  locator,
  ts: T + n,
  text,
});
const commit = (i: number, text: string): SearchHit => hit('commit', String(i).repeat(40), text);
const decisionHit = (i: number, text: string): SearchHit => hit('decision', `dec${i}`, text, 'decisions');
const info = (id: string): DecisionInfo => ({
  title: `Decision ${id}`,
  status: 'active',
  date: '2026-01-09',
  sources: [],
});
const o = (question: string | undefined, supplement: SearchHit[]) => ({
  projectDir: '/p',
  sessionTitle: () => undefined,
  decision: info as (id: string) => DecisionInfo,
  question,
  supplement,
});
const blocks = (e: ReturnType<typeof buildEvidence>) => e.documents.flatMap((d) => d.blocks.map((b) => b.text));

/** A long text of filler sentences with the wanted sentence deep inside it. */
const filler = (n2: number, tag: string): string =>
  Array.from({ length: n2 }, (_, i) => `Filler line ${tag} number ${i} says nothing useful here.`).join('\n');

describe('history supplement packing', () => {
  it('sends all seven documents when they overrun the budget whole, each within its share', () => {
    const decisions = [1, 2, 3].map((i) => decisionHit(i, `${filler(120, `d${i}`)}\nThe zebra quartz rule applies.`));
    const raw = [4, 5, 6, 7].map((i) => commit(i, `${filler(120, `c${i}`)}\nThe zebra quartz rule applies.`));
    const whole = [...decisions, ...raw].reduce((a, h) => a + h.text.length, 0);
    expect(whole).toBeGreaterThan(SUPPLEMENT_BUDGET_CHARS * 3);
    const e = buildEvidence([], o('zebra quartz rule', [...decisions, ...raw]));
    const texts = blocks(e);
    expect(texts).toHaveLength(7);
    expect(texts.reduce((a, t) => a + t.length, 0)).toBeLessThanOrEqual(SUPPLEMENT_BUDGET_CHARS);
    for (const t of texts) expect(t).toContain('zebra quartz rule');
    expect(e.totalChars).toBeLessThanOrEqual(SUPPLEMENT_BUDGET_CHARS);
  });

  it('cuts a long document to the window with the most question words, marked on both sides', () => {
    const text = `${filler(80, 'a')}\nThe zebra quartz rule decides the feed.\n${filler(80, 'b')}`;
    const e = buildEvidence([], o('zebra quartz feed', [commit(1, text)]));
    const t = blocks(e)[0];
    expect(t.startsWith(COMMIT_HEAD('1'.repeat(40)) + '[...]\n')).toBe(true);
    expect(t).toContain('The zebra quartz rule decides the feed.');
    expect(t.endsWith('\n[...]')).toBe(true);
    expect(t.length).toBeLessThan(1500);
    // whole lines only
    const body = t.slice(COMMIT_HEAD('1'.repeat(40)).length + 6, t.length - 6);
    for (const line of body.split('\n')) expect(text.split('\n')).toContain(line);
  });

  it('keeps the start of a document whose question words are at the start, marked only at the end', () => {
    const text = `The zebra quartz rule decides the feed.\n${filler(150, 'z')}`;
    const t = blocks(buildEvidence([], o('zebra quartz feed', [commit(1, text)])))[0];
    expect(t.startsWith(`${COMMIT_HEAD('1'.repeat(40))}The zebra quartz rule decides the feed.\n`)).toBe(true);
    expect(t.endsWith('\n[...]')).toBe(true);
    expect(t).not.toContain('\n[...]\nThe zebra');
    expect(t.slice(COMMIT_HEAD('1'.repeat(40)).length).startsWith('[...]')).toBe(false);
  });

  it('sends a short document whole and gives its unused share to the next in rank order', () => {
    const short = commit(1, 'zebra short note');
    const long = commit(2, `${filler(10, 'x')}\nzebra tail`.padEnd(2000, ' .'));
    const long2 = commit(3, `${filler(10, 'y')}\nzebra tail two`.padEnd(2000, ' .'));
    const e = buildEvidence([], o('zebra', [short, long, long2]));
    const texts = blocks(e);
    expect(texts[0]).toBe(COMMIT_HEAD('1'.repeat(40)) + 'zebra short note');
    // the second gets more than a plain share because the first left its share unused
    const share = (t: string): number => t.length;
    const alone = blocks(buildEvidence([], o('zebra', [long, long2])));
    expect(share(texts[1])).toBeGreaterThan(share(alone[0]));
    expect(texts.reduce((a, t) => a + t.length, 0)).toBeLessThanOrEqual(SUPPLEMENT_BUDGET_CHARS);
  });

  it('gives byte-identical documents when the supplement fitted whole before', () => {
    const hits = [
      decisionHit(1, 'Gate the check on the feed.'),
      commit(2, 'nightly feed gate commit'),
      commit(3, 'another feed commit'),
    ];
    const e = buildEvidence([], o('nightly feed gate', hits));
    // The old rule: head + newline + the whole text, one block per document, in group order.
    expect(blocks(e)).toEqual([
      DECISION_HEAD + 'Gate the check on the feed.',
      COMMIT_HEAD('2'.repeat(40)) + 'nightly feed gate commit',
      COMMIT_HEAD('3'.repeat(40)) + 'another feed commit',
    ]);
    expect(e.documents.map((d) => d.title)).toEqual([
      'Decision record: Decision dec1',
      'Commit 2222222',
      'Commit 3333333',
    ]);
    expect(e.documents.map((d) => d.kind)).toEqual(['history', 'history', 'history']);
    expect(e).toEqual(buildEvidence([], o(undefined, hits)));
  });

  it('keeps labels, dates and references of an excerpted document, and adds no duplicate text', () => {
    const text = `${filler(100, 'a')}\nzebra marker line\n${filler(100, 'b')}`;
    const a = commit(1, text);
    const e = buildEvidence([], o('zebra marker', [a, { ...a, locator: 'f'.repeat(40) }]));
    expect(e.documents).toHaveLength(1);
    expect(e.documents[0].title).toBe('Commit 1111111');
    const ref = Object.values(e.references)[0];
    expect(ref).toMatchObject({
      kind: 'history',
      sessionId: '1'.repeat(40),
      title: 'commit 1111111',
      date: '2026-01-10',
    });
  });

  it('leaves code documents and the main budget alone', () => {
    const code = hit('code', 'L1-3', 'File: src/a.ts (lines 1-3)\nzebra();', '/p/src/a.ts');
    const base = buildEvidence([code], { projectDir: '/p', sessionTitle: () => undefined });
    const withSup = buildEvidence([code], o('zebra', [commit(1, `${filler(200, 'q')}\nzebra`)]));
    expect(withSup.documents[0]).toEqual(base.documents[0]);
    expect(withSup.documents).toHaveLength(2);
  });

  it('starts at the beginning when the document has none of the question words, or the list is empty', () => {
    const text = `${filler(100, 'a')}`;
    const none = blocks(buildEvidence([], o('zebra quartz', [commit(1, text)])))[0];
    expect(none.startsWith(COMMIT_HEAD('1'.repeat(40)) + 'Filler line a number 0')).toBe(true);
    expect(none.endsWith('\n[...]')).toBe(true);
    const empty = blocks(buildEvidence([], o('the of and', [commit(1, text)])))[0];
    expect(empty).toBe(none);
    expect(blocks(buildEvidence([], o(undefined, [commit(1, text)])))[0]).toBe(none);
  });

  it('cuts one very long line by characters, without losing the words', () => {
    const line = `${'filler '.repeat(1500)}zebra quartz ${'filler '.repeat(1500)}`;
    const e = buildEvidence([], o('zebra quartz', [commit(1, line)]));
    const t = blocks(e)[0];
    expect(t).toContain('zebra quartz');
    expect(t.length).toBeLessThanOrEqual(SUPPLEMENT_BUDGET_CHARS / 7 + 400);
    expect(t.slice(COMMIT_HEAD('1'.repeat(40)).length).startsWith('[...]')).toBe(true);
  });
});
