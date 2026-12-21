import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { buildEpisodes } from '../../../../src/main/brain/understand/episodes';
import { mineDecisions, type MiningDeps } from '../../../../src/main/services/notes/decision-mining';
import { historyPending } from '../../../../src/main/services/notes/notes';
import { clearStopRecord } from '../../../../src/main/services/notes/build-record';
import { commitDoc, T, DAY, QUOTE1, PAD, shaOf, seedMany, deps as miningDeps } from '../../../helpers/decision-mining';
import { dbPath, fixtureRun, setup, settled } from '../../../helpers/notes-service';

const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
});

describe('historyPending', () => {
  it('is the set of pieces the next history pass reads, with the pieces left out after two failed tries excluded', async () => {
    const store = new Store(':memory:');
    stores.push(store);
    const list = [1, 2, 3, 4, 5].map((n) => ({ sha: shaOf(n), ts: T + n * DAY, n }));
    store.docs.replaceSource(
      'git',
      list.map((c) => commitDoc(c.sha, c.ts, `Change ${c.n}\n${QUOTE1}${PAD}`)),
      list.map((c) => ({ sha: c.sha, path: 'src/queue.ts' })),
    );
    expect(historyPending(store)).toBe(5);
    const failing = new Set([2, 4]);
    const asked: number[] = [];
    const call: MiningDeps['call'] = async (_i, message) => {
      const n = Number(/Change (\d+)/.exec(message)?.[1]);
      asked.push(n);
      if (failing.has(n)) throw new Error('bad reply');
      return { text: '{"decisions": []}', costUsd: 0 };
    };
    await mineDecisions(miningDeps(store, call));
    await mineDecisions(miningDeps(store, call));
    // 2 and 4 failed twice and are left out; nothing else is unread.
    expect(historyPending(store)).toBe(0);
    // A new piece is unread again.
    store.docs.replaceSource(
      'git',
      [...list, { sha: shaOf(6), ts: T + 6 * DAY, n: 6 }].map((c) =>
        commitDoc(c.sha, c.ts, `Change ${c.n}\n${QUOTE1}${PAD}`),
      ),
      [1, 2, 3, 4, 5, 6].map((n) => ({ sha: shaOf(n), path: 'src/queue.ts' })),
    );
    expect(historyPending(store)).toBe(1);
    asked.length = 0;
    await mineDecisions(miningDeps(store, call));
    expect(asked).toEqual([6]);
    expect(historyPending(store)).toBe(0);
  });
});

describe('a build cut off in the history', () => {
  it('leaves unread history in the status after a reopen, and a second build reads the rest', async () => {
    const seeded = new Store(dbPath);
    seedMany(seeded, 12); // enough pieces that a build stopped at its first reading call leaves some unread
    seeded.close();
    const first = setup();
    first.svc.grantConsent('p1');
    const base = fixtureRun();
    // Stop the build at its first reading call: the app is closed while the history is being read.
    const run: typeof base = async (opts) => {
      if (Object.keys(opts.tools).length === 0) first.svc.stop('p1');
      return base(opts);
    };
    first.deps.run = run;
    await first.svc.build('p1');
    await settled(first.svc);
    const s = new Store(dbPath);
    const unread = buildEpisodes(s).length;
    clearStopRecord(s); // a closed app writes no stop record
    s.close();
    expect(unread).toBeGreaterThan(0);
    first.close();

    const reopened = setup();
    const before = reopened.svc.status('p1');
    expect(before.last).toBeNull();
    expect(before.pendingHistory).toBe(unread);

    await reopened.svc.build('p1');
    await settled(reopened.svc);
    const after = reopened.svc.status('p1');
    expect(after.pendingHistory).toBeLessThan(before.pendingHistory);
    expect(after.pendingHistory).toBe(0);
    reopened.close();
  });
});

describe('the unread-history count after an index', () => {
  it('counts history the index added after the count was last read', async () => {
    const seeded = new Store(dbPath);
    seedMany(seeded, 12);
    seeded.close();
    const app = setup();
    app.svc.grantConsent('p1');
    await app.svc.build('p1');
    await settled(app.svc);
    expect(app.svc.status('p1').pendingHistory).toBe(0);

    const s = new Store(dbPath);
    seedMany(s, 15); // the same 12 commits and 3 new ones
    s.close();
    app.svc.onIndexed('p1');
    expect(app.svc.status('p1').pendingHistory).toBe(3);
    app.close();
  });
});
