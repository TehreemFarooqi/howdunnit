import { describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { recomputeStatuses, type Decision } from '../../../../src/main/brain/understand/decisions';
import { OFF_BRANCH_NOTE, commitHeadLine } from '../../../../src/main/brain/index/commit-branch';
import { SHA1, SHA2, SHA3, SHA4, T, commitDoc, decisionRecord } from '../../../helpers/decision-mining';

// Decisions resting on commits off the checked-out branch. The commits are written into the index as a sync of a repository
// with a checked-out branch and a second local branch would write them: the second branch's commits carry its name and the
// off-branch note in their first line.

// The off-branch commits sort first, so a record that rests on one of each is not labelled only because of how the commits are ordered.
const FEATURE_ONE = SHA1;
const FEATURE_TWO = SHA2;
const MAIN_ONE = SHA3;
const MAIN_TWO = SHA4;

function setup(): Store {
  const store = new Store(':memory:');
  const off = (sha: string, message: string) => ({
    ...commitDoc(sha, T, message),
    text: commitHeadLine(sha, '2026-01-10', message, 'feature/x'),
  });
  const docs = [
    commitDoc(MAIN_ONE, T, 'main one'),
    commitDoc(MAIN_TWO, T, 'main two'),
    off(FEATURE_ONE, 'feature one'),
    off(FEATURE_TWO, 'feature two'),
  ];
  store.docs.replaceSource(
    'git',
    docs,
    docs.map((d) => ({ sha: d.locator, path: 'src/b.ts' })),
  );
  // The anchor file exists in the code on disk now.
  store.fileTable.replaceFileIndex({
    path: '/p/src/b.ts',
    rel: 'src/b.ts',
    lang: 'ts',
    role: 'code',
    method: 'x',
    lines: 10,
    pathTokens: 'src/b.ts',
    symbolTokens: '',
    symbols: [],
    imports: [],
  });
  store.docs.replaceSource('/p/src/b.ts', [
    { kind: 'code', source: '/p/src/b.ts', locator: 'L1-10', ts: 1, text: 'content' },
  ]);
  return store;
}
const record = (over: Partial<Decision>): Decision =>
  decisionRecord({
    title: 'Use a queue table',
    statement: 'Jobs live in a table.',
    reason: 'Simple.',
    alternatives: [],
    anchors: ['src/b.ts'],
    evidence: [],
    ...over,
  });
const put = (store: Store, d: Decision): void =>
  store.decisions.putDecisions({ id: d.episode, hash: `h-${d.id}`, files: [] }, [d]);

describe('decisions resting on commits off the checked-out branch', () => {
  it('is unknown and says which branch, even though its anchor is in the code', async () => {
    const store = setup();
    put(
      store,
      record({
        episode: `commit:${FEATURE_ONE}`,
        evidence: [{ ref: `commit:${FEATURE_ONE.slice(0, 7)}`, quote: 'feature one' }],
      }),
    );
    await recomputeStatuses(store, { prune: true });
    expect(store.decisions.get('d1')?.status).toBe('unknown');
    expect(store.decisions.get('d1')?.statusNote).toBe('off-branch');
    const [doc] = store.docs.docsOf('decisions');
    expect(doc.text).toContain('Decision (unknown,');
    expect(doc.text).toContain(`On branch feature/x, ${OFF_BRANCH_NOTE}.`);
    expect(doc.text).not.toContain('implemented');
  });

  it('is unknown when it is mined from an off-branch commit that only conversations cite', async () => {
    const store = setup();
    put(
      store,
      record({
        episode: `commit:${FEATURE_TWO}`,
        evidence: [{ ref: 'exchange:s1#u1', quote: 'a quote that is long enough' }],
      }),
    );
    await recomputeStatuses(store, { prune: false });
    expect(store.decisions.get('d1')?.status).toBe('unknown');
    expect(store.docs.docsOf('decisions')[0].text).toContain(`On branch feature/x, ${OFF_BRANCH_NOTE}.`);
  });

  it.each([
    ['mined from a commit on the checked-out branch and citing one off it', MAIN_ONE, FEATURE_ONE],
    ['mined from a commit off the checked-out branch and citing one on it', FEATURE_ONE, MAIN_ONE],
  ])('is not labelled when it is %s', async (_name, mined, cited) => {
    const store = setup();
    put(
      store,
      record({
        episode: `commit:${mined}`,
        evidence: [
          { ref: `commit:${mined.slice(0, 7)}`, quote: 'main one' },
          { ref: `commit:${cited.slice(0, 7)}`, quote: 'feature one' },
        ],
      }),
    );
    await recomputeStatuses(store, { prune: true });
    expect(store.decisions.get('d1')?.status).toBe('implemented');
    expect(store.docs.docsOf('decisions')[0].text).not.toContain('On branch');
  });
});
