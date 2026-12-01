import { describe, expect, it } from 'vitest';
import { historyLabeller } from '../../../../src/main/brain/answer/pipeline';
import { commitHeadLine } from '../../../../src/main/brain/index/commit-branch';
import { Store } from '../../../../src/main/brain/index/store';
import { allEpisodes } from '../../../../src/main/brain/understand/episodes';
import { buildMapDigest } from '../../../../src/main/brain/understand/map-digest';

const SHA1 = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const SHA2 = 'b2c3d4e5f60718293a4b5c6d7e8f901234567890';
const TS = Date.UTC(2026, 10, 18, 12);
const SESSION = 'C:/claude/projects/p/s1.jsonl';

function fixture(): Store {
  const store = new Store(':memory:');
  store.docs.replaceSource(
    'git',
    [
      {
        kind: 'commit',
        source: 'git',
        locator: SHA1,
        ts: TS,
        text: `${commitHeadLine(SHA1, '2026-11-18T10:00:00Z', 'Claim jobs (fast): yes')}\n\nA long enough body to make this commit its own episode in the history pass.`,
      },
      {
        kind: 'commit',
        source: 'git',
        locator: SHA2,
        ts: TS + 1000,
        text: commitHeadLine(SHA2, '2026-11-19T10:00:00Z', 'Retry later', 'feature/retry'),
      },
    ],
    [
      { sha: SHA1, path: 'src/queue.ts' },
      { sha: SHA2, path: 'src/queue.ts' },
    ],
  );
  store.docs.replaceSource('C:/notes.md', [
    {
      kind: 'memory',
      source: 'C:/notes.md',
      locator: 'notes.md',
      ts: TS,
      text: 'Memory note notes.md:\nKeep the queue simple.',
    },
  ]);
  store.docs.replaceSource(SESSION, [
    { kind: 'message', source: SESSION, locator: 's1#1', ts: TS, text: 'hello' },
    { kind: 'title', source: SESSION, locator: 's1#title', ts: TS, text: 'Session: Queue design' },
  ]);
  return store;
}

describe('what each reader takes from commit, memory and session text', () => {
  it('labels a commit, an off-branch commit, a memory note and a session', () => {
    const label = historyLabeller(fixture());
    expect(label({ type: 'commit', sha: SHA1 })).toEqual({
      label: 'a1b2c3d Claim jobs (fast): yes',
      date: '2026-11-18',
    });
    expect(label({ type: 'commit', sha: SHA2 })).toEqual({ label: 'b2c3d4e', date: '2026-11-18' });
    expect(label({ type: 'memory', locator: 'notes.md' })).toEqual({
      label: 'Memory note notes.md',
      date: '2026-11-18',
    });
    expect(label({ type: 'session', locator: 's1#1' } as never)).toEqual({ label: 'Queue design', date: '2026-11-18' });
  });

  it('reads memory notes, session titles and off-branch commits', () => {
    const store = fixture();
    expect(store.history.memoryNotes()[0].text).toBe('Keep the queue simple.');
    expect(store.docs.sessionTitle(SESSION)).toBe('Queue design');
    expect([...store.docs.offBranchCommits()]).toEqual([[SHA2, 'feature/retry']]);
  });

  it('feeds the episodes and the map digest', () => {
    const store = fixture();
    const e = allEpisodes(store).find((x) => x.id === `commits:${SHA1}`);
    expect(e?.text).toBe(
      'Commit a1b2c3d (2026-11-18) [commit:a1b2c3d]\nClaim jobs (fast): yes\n\nA long enough body to make this commit its own episode in the history pass.\nFiles: src/queue.ts\n\nCommit b2c3d4e (2026-11-18) [commit:b2c3d4e]\nRetry later\nFiles: src/queue.ts',
    );
    expect(buildMapDigest(store).text).toContain('- Queue design');
  });
  it('cuts the commit label at any line break the subject holds', () => {
    const store = new Store(':memory:');
    store.docs.replaceSource('git', [
      {
        kind: 'commit',
        source: 'git',
        locator: SHA1,
        ts: TS,
        text: commitHeadLine(SHA1, '2026-11-18T10:00:00Z', 'one\u2028two'),
      },
    ]);
    expect(historyLabeller(store)({ type: 'commit', sha: SHA1 })).toEqual({ label: 'a1b2c3d one', date: '2026-11-18' });
  });
});
