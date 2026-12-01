import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JobQueue } from '../src/queue.ts';

function recordingDb(rows: unknown[] = []) {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  return {
    calls,
    db: {
      query: async (sql: string, params?: unknown[]) => {
        calls.push({ sql, params });
        return { rows } as { rows: never[] };
      },
    },
  };
}

test('claiming locks the rows it picks and skips rows another worker holds', async () => {
  const { db, calls } = recordingDb([{ id: 'a', kind: 'invoice', payload: {} }]);
  const jobs = await new JobQueue(db).claim(1);
  assert.equal(jobs.length, 1);
  assert.match(calls[0].sql, /FOR UPDATE SKIP LOCKED/);
  assert.deepEqual(calls[0].params, [1]);
});

test('scheduling the same job twice is harmless', async () => {
  const { db, calls } = recordingDb();
  await new JobQueue(db).enqueue({ id: 'invoice:c1:2026-11', kind: 'invoice', payload: {} });
  assert.match(calls[0].sql, /ON CONFLICT \(id\) DO NOTHING/);
});

test('a claimed job that was never completed can be put back', async () => {
  const { db } = recordingDb([{ id: 'a' }, { id: 'b' }]);
  assert.equal(await new JobQueue(db).requeueStale(15), 2);
});
