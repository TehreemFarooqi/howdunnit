import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Store } from '../../../../../src/main/brain/index/store';
import { buildNotes } from '../../../../../src/main/services/notes/build/orchestrator';
import { buildDeps, newStore } from '../../../../helpers/staged-agent';
import { guideAgent } from '../../../../helpers/guide-agent';

// What a build reports of the time a stage took.

let store: Store;
beforeEach(() => {
  store = newStore();
});
afterEach(() => store.close());

describe('time is reported as wall-clock', () => {
  it('gives the decisions entry a wallMs', async () => {
    const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
    const body = 'We chose to keep the retry list in memory because a restart may drop it. '.repeat(4);
    store.docs.replaceSource(
      'git',
      [
        {
          kind: 'commit',
          source: 'git',
          locator: SHA,
          ts: Date.UTC(2026, 0, 10),
          text: `Commit ${SHA.slice(0, 7)} (2026-01-10): Keep retries\n${body}`,
        },
      ],
      [{ sha: SHA, path: 'src/queue.ts' }],
    );
    const r = await buildNotes(buildDeps(store, { run: guideAgent().run, pageConcurrency: 1 }));
    const decisions = r.stages.find((s) => s.name === 'decisions')!;
    expect(decisions.wallMs).toBeGreaterThanOrEqual(0);
  });
});
