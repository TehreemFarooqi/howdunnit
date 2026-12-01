import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Job } from '../src/jobs.ts';
import { JobQueue } from '../src/queue.ts';

function fakeRedis() {
  const list: string[] = [];
  return {
    lpush: async (_key: string, value: string) => list.unshift(value),
    rpop: async () => list.pop() ?? null,
  };
}

test('jobs come out in the order they went in', async () => {
  const queue = new JobQueue(fakeRedis());
  const a: Job = { id: 'a', kind: 'invoice', payload: {} };
  const b: Job = { id: 'b', kind: 'invoice', payload: {} };
  await queue.enqueue(a);
  await queue.enqueue(b);
  assert.deepEqual(await queue.claim(), a);
  assert.deepEqual(await queue.claim(), b);
  assert.equal(await queue.claim(), null);
});
