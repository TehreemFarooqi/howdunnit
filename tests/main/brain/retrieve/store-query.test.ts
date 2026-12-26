import { describe, it, expect, vi } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { toFtsQuery } from '../../../../src/main/brain/retrieve/query';
import { retrieve } from '../../../../src/main/brain/retrieve/retrieve';
import type { NewDoc } from '../../../../src/main/brain/types';

const doc = (text: string, ts: number, source = 's1'): NewDoc => ({ kind: 'message', source, locator: 'L1', ts, text });
const search = (s: Store, q: string, k = 10) => s.docs.search(toFtsQuery(q) ?? '""', k);

describe('toFtsQuery', () => {
  it('keeps content words, splits identifiers and ORs quoted terms', () => {
    expect(toFtsQuery('How do we deploy the deploy_staging runAnswer step?')).toBe(
      '"deploy" OR "deploy_staging" OR "staging" OR "runanswer" OR "run" OR "answer" OR "step"',
    );
  });

  it('returns null when only stopwords are left', () => {
    expect(toFtsQuery('What is it and why?')).toBeNull();
  });

  it('turns FTS syntax in a question into plain words', () => {
    expect(toFtsQuery('NEAR("deploy" * OR prod) AND ^staging')).toBe('"near" OR "deploy" OR "prod" OR "staging"');
  });
});

describe('retrieve with a kinds filter', () => {
  it('does not search a lane the filter excludes, and returns only the other lane, k unchanged', () => {
    const s = new Store(':memory:');
    for (let i = 0; i < 5; i++) {
      s.docs.replaceSource(`h${i}`, [
        { kind: 'message', source: `h${i}`, locator: 'L1', ts: i, text: `queue claim topic number ${i}` },
      ]);
      s.docs.replaceSource(`c${i}`, [
        { kind: 'commit', source: `c${i}`, locator: `c${i}`, ts: i, text: `queue claim commit number ${i}` },
      ]);
      s.docs.replaceSource(`f${i}`, [
        { kind: 'code', source: `f${i}`, locator: 'L1-2', ts: i, text: `queue claim code number ${i}` },
      ]);
    }
    const spy = vi.spyOn(s.docs, 'search');
    const history = vi.spyOn(s.lookup, 'ranked');
    const onlyCode = retrieve(s, 'why queue claim', 4, { kinds: new Set(['code']) });
    expect(onlyCode).toHaveLength(4);
    expect(onlyCode.every((h) => h.kind === 'code')).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(history).not.toHaveBeenCalled(); // the history lane has no allowed kind: not searched
    spy.mockClear();
    const onlyHistory = retrieve(s, 'why queue claim', 4, { kinds: new Set(['message']) });
    expect(onlyHistory).toHaveLength(4);
    expect(onlyHistory.every((h) => h.kind === 'message')).toBe(true);
    expect(spy).not.toHaveBeenCalled();
    expect(history.mock.calls.every(([, kinds]) => kinds.join() === 'message')).toBe(true);
  });
});

describe('Store', () => {
  it('finds documents and replaces a source without leaving duplicates', () => {
    const s = new Store(':memory:');
    s.docs.replaceSource('a.ts', [doc('deploy with ship.py to production', 1)]);
    s.docs.replaceSource('a.ts', [doc('deploy with ship.py to staging', 2)]);
    const hits = search(s, 'deploy');
    expect(hits).toHaveLength(1);
    expect(hits[0].text).toContain('staging');
    s.docs.deleteSource('a.ts');
    expect(search(s, 'deploy')).toHaveLength(0);
  });

  it('collapses identical text from different sources into one result', () => {
    const s = new Store(':memory:');
    s.docs.replaceSource('s1', [doc('Redis lost jobs on failover', 1)]);
    s.docs.replaceSource('s2', [doc('redis  lost jobs on   failover', 2)]);
    expect(search(s, 'redis failover')).toHaveLength(1);
  });

  it('ranks the newer document first when scores tie', () => {
    const s = new Store(':memory:');
    s.docs.replaceSource('s1', [doc('queue uses alpha', 1000)]);
    s.docs.replaceSource('s2', [doc('queue uses bravo', 2000)]);
    expect(search(s, 'queue').map((h) => h.text)).toEqual(['queue uses bravo', 'queue uses alpha']);
  });

  it('never throws on an unsearchable query', () => {
    expect(new Store(':memory:').docs.search('"unterminated', 5)).toEqual([]);
  });

  it('searches only the kinds asked for', () => {
    const s = new Store(':memory:');
    s.docs.replaceSource('s1', [doc('deploy the queue', 1)]);
    s.docs.replaceSource('a.ts', [
      { kind: 'code', source: 'a.ts', locator: 'L1-2', ts: 1, text: 'function deploy() {}' },
    ]);
    expect(s.docs.search(toFtsQuery('deploy') ?? '', 10, ['code']).map((h) => h.kind)).toEqual(['code']);
  });

  it('stores file rows and metadata', () => {
    const s = new Store(':memory:');
    s.files.putFile({ path: 'C:\\p\\a.ts', kind: 'repo', size: 10, mtimeMs: 5.7, present: true, info: '{}' });
    expect(s.files.get('C:\\p\\a.ts')).toMatchObject({ size: 10, mtimeMs: 5, present: true });
    s.meta.set('k', 'v');
    expect(s.meta.get('k')).toBe('v');
  });

  it('clears meta keys by a prefix taken literally: _ and % in it match only themselves', () => {
    const s = new Store(':memory:');
    const keys = ['a_b:1', 'axb:1', 'a%c:1', 'a-zc:1', 'A_B:1'];
    for (const k of keys) s.meta.set(k, 'v');
    s.notes.clearAll(['a_b:', 'a%c:']);
    expect(keys.map((k) => s.meta.get(k))).toEqual([undefined, 'v', undefined, 'v', 'v']);
  });
});

describe('retrieve', () => {
  it('keeps code in the results when session history matches the question more strongly', () => {
    const s = new Store(':memory:');
    s.docs.replaceSource(
      's1',
      Array.from({ length: 12 }, (_, i) => doc(`retry the billing retry job, retry ${i}`, i)),
    );
    s.docs.replaceSource('billing.ts', [
      {
        kind: 'code',
        source: 'billing.ts',
        locator: 'L1-9',
        ts: 0,
        text: 'export function retryBilling() { /* billing */ }',
      },
    ]);
    expect(search(s, 'billing retry').some((h) => h.kind === 'code')).toBe(false);
    const hits = retrieve(s, 'why billing retry', 10);
    expect(hits).toHaveLength(10);
    expect(hits.filter((h) => h.kind === 'code')).toHaveLength(1);
  });

  it('returns nothing for a question with no searchable words', () => {
    expect(retrieve(new Store(':memory:'), 'what is it?', 10)).toEqual([]);
  });

  it('keeps one copy of text found in both lanes, the newest, as search does', () => {
    const s = new Store(':memory:');
    s.docs.replaceSource('s1', [doc('redis  lost jobs on   failover', 1000)]);
    s.docs.replaceSource('m.md', [
      { kind: 'memory', source: 'm.md', locator: 'L1', ts: 2000, text: 'Redis lost jobs on failover' },
    ]);
    expect(retrieve(s, 'why redis failover', 10).map((h) => [h.kind, h.ts])).toEqual([['memory', 2000]]);
  });
});
