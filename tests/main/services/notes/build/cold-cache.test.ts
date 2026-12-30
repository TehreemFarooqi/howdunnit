import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildNotes } from '../../../../../src/main/services/notes/build/orchestrator';
import { codeStore, largeCodeStore, guideAgent, type GuideCall } from '../../../../helpers/guide-agent';
import { buildDeps } from '../../../../helpers/staged-agent';

// A run that loads the code anew pays for it once: one call goes alone, and the others read it from the provider's cache.

afterEach(() => vi.restoreAllMocks());

// The calls come after a real index is read, which takes up to half a second alone and longer beside the other test files.
// waitFor gives up after one second unless told otherwise.
const SOON = { timeout: 10_000 };

const guideCall = (c: GuideCall): boolean => c.kind === 'parts' || c.kind === 'chapters';

/** A preparation whose first call after the opening is held until the test lets it go. */
async function held(store: ReturnType<typeof codeStore>, refuse?: (c: GuideCall, n: number) => Error | undefined) {
  const began: GuideCall[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const agent = guideAgent({
    onCall: async (c) => {
      if (!guideCall(c)) return;
      const n = began.push(c);
      const err = refuse?.(c, n);
      if (err) throw err;
      await gate;
    },
  });
  const out = buildNotes(buildDeps(store, { run: agent.run, pageConcurrency: 3 }));
  const settled = () => new Promise((resolve) => setTimeout(resolve, 200));
  return { began, release, out, settled };
}

describe('the calls of the guide while the cache is cold', () => {
  it('start all at once after an opening written in the same run', async () => {
    const store = codeStore();
    const r = await held(store);
    await vi.waitFor(() => expect(r.began).toHaveLength(3), SOON);
    r.release();
    expect((await r.out).reason).toBe('finished');
    store.close();
  });

  it('start with one alone when a preparation goes on, and the others once its reply begins', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = codeStore();
    const stopped = guideAgent({
      onCall: (c) => {
        if (guideCall(c)) throw Object.assign(new Error('x'), { statusCode: 401 });
      },
    });
    await buildNotes(buildDeps(store, { run: stopped.run }));
    const r = await held(store);
    await vi.waitFor(() => expect(r.began).toHaveLength(1), SOON);
    await r.settled();
    expect(r.began).toHaveLength(1);
    r.began[0].opts.onReply!();
    await vi.waitFor(() => expect(r.began).toHaveLength(3), SOON);
    r.release();
    expect((await r.out).reason).toBe('finished');
    store.close();
  });

  it('start with one alone after the room was halved', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = largeCodeStore();
    const tooLong = (): Error => Object.assign(new Error('prompt is too long'), { statusCode: 400 });
    // The first round goes at once, after the opening; each of its calls is refused for size.
    const r = await held(store, (_c, n) => (n <= 3 ? tooLong() : undefined));
    await vi.waitFor(() => expect(r.began).toHaveLength(4), SOON);
    await r.settled();
    expect(r.began).toHaveLength(4);
    r.began[3].opts.onReply!();
    await vi.waitFor(() => expect(r.began).toHaveLength(6), SOON);
    r.release();
    expect((await r.out).reason).toBe('finished');
    store.close();
  });
});
