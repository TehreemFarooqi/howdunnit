import type { Store } from '../../src/main/brain/index/store';
import type { Decision } from '../../src/main/brain/model/decision';
import { type MiningDeps } from '../../src/main/services/notes/decision-mining';

export const SHA1 = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
export const SHA2 = 'b2c3d4e5f60718293a4b5c6d7e8f901234567890';
export const SHA3 = 'c3d4e5f60718293a4b5c6d7e8f90123456789012';
export const SHA4 = 'd4e5f60718293a4b5c6d7e8f9012345678901234';
export const SHA5 = 'e5f60718293a4b5c6d7e8f901234567890123456';
export const SHA6 = 'f60718293a4b5c6d7e8f90123456789012345678';
export const T = Date.UTC(2026, 0, 10, 12, 0, 0);
export const DAY = 86_400_000;

export const QUOTE1 = 'We chose SQLite instead of Redis because it ships with Node.';
export const QUOTE2 = 'We keep the retry list in memory because a restart may drop it.';
export const QUOTE3 = 'We never send the raw patch because it may hold secrets.';

// A body of at least 200 characters keeps a commit an episode of its own (shorter ones are read together).
export const PAD =
  ' The earlier setup needed a separate server process, which made local work slow and hard to repeat.'.repeat(2);

export function commitDoc(sha: string, ts: number, message: string) {
  return {
    kind: 'commit' as const,
    source: 'git',
    locator: sha,
    ts,
    text: `Commit ${sha.slice(0, 7)} (2026-01-10): ${message}`,
  };
}

/** Commits are mined newest first: SHA3, SHA2, SHA1. */
export function seed(store: Store, n = 2): void {
  const all = [
    { sha: SHA1, ts: T, message: `Switch the queue to SQLite\n${QUOTE1}${PAD}` },
    { sha: SHA2, ts: T + DAY, message: `Keep retries in memory\n${QUOTE2}${PAD}` },
    { sha: SHA3, ts: T + 2 * DAY, message: `Do not send raw patches\n${QUOTE3}${PAD}` },
    { sha: SHA4, ts: T + 3 * DAY, message: `Fourth change\n${QUOTE1}${PAD}` },
    { sha: SHA5, ts: T + 4 * DAY, message: `Fifth change\n${QUOTE1}${PAD}` },
    { sha: SHA6, ts: T + 5 * DAY, message: `Sixth change\n${QUOTE1}${PAD}` },
  ].slice(0, n);
  store.docs.replaceSource(
    'git',
    all.map((c) => commitDoc(c.sha, c.ts, c.message)),
    all.map((c) => ({ sha: c.sha, path: 'src/queue.ts' })),
  );
}

export const record = (
  title: string,
  quote: string,
  ref: string,
  over: Record<string, unknown> = {},
): Record<string, unknown> => ({
  title,
  statement: `${title}.`,
  reason: quote,
  reasonQuote: quote,
  alternatives: [],
  kind: 'architecture',
  anchors: ['src/queue.ts'],
  evidence: [{ ref, quote }],
  replaces: null,
  ...over,
});
export const reply = (...records: Array<Record<string, unknown>>): string => JSON.stringify({ decisions: records });
export const ref = (sha: string): string => `commit:${sha.slice(0, 7)}`;

/** A scripted call: the n-th call gets the n-th answer (the last repeats); an Error is thrown. */
export function scriptedCall(answers: Array<string | Error>, cost: number | null = 0.001) {
  const calls: Array<{ instructions: string; message: string }> = [];
  const call: MiningDeps['call'] = async (instructions, message) => {
    calls.push({ instructions, message });
    const a = answers[Math.min(calls.length - 1, answers.length - 1)];
    if (a instanceof Error) throw a;
    return { text: a, costUsd: cost };
  };
  return { call, calls };
}

export const noRedact = async (t: string[]): Promise<string[]> => t;

export function deps(store: Store, call: MiningDeps['call'], over: Partial<MiningDeps> = {}): MiningDeps {
  return { store, call, model: 'claude-haiku-5-5', providerId: 'anthropic', shouldStop: () => false, ...over };
}

// ---- Bounds, order and resuming. Every commit below is a piece of history of its own and has the same length.

export const shaOf = (n: number): string => (n + 0x10000).toString(16).padEnd(40, '0');
/** `n` commits with long bodies and equal-length messages, newest last; each touches the files given for its index. */
export function seedMany(store: Store, n: number, filesOf: (i: number) => string[] = () => ['src/queue.ts']): void {
  const list = Array.from({ length: n }, (_, i) => ({
    sha: shaOf(i + 1),
    ts: T + i * DAY,
    message: `Change number ${String(i).padStart(4, '0')}\n${QUOTE1}${PAD}`,
  }));
  store.docs.replaceSource(
    'git',
    list.map((c) => commitDoc(c.sha, c.ts, c.message)),
    list.flatMap((c, i) => filesOf(i).map((path) => ({ sha: c.sha, path }))),
  );
}

/** Calls that wait until they are released, and count how many are in flight. */
export function gatedCalls(cost = 0) {
  const messages: string[] = [];
  const waiting: Array<() => void> = [];
  let active = 0;
  let peak = 0;
  const call: MiningDeps['call'] = (_instructions, message) =>
    new Promise((resolve) => {
      messages.push(message);
      active += 1;
      peak = Math.max(peak, active);
      waiting.push(() => {
        active -= 1;
        resolve({ text: reply(), costUsd: cost });
      });
    });
  return {
    call,
    messages,
    active: () => active,
    peak: () => peak,
    release: () => waiting.splice(0).forEach((f) => f()),
  };
}
export const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 15));
/** Turns of the event loop that let everything already able to run run. No clock decides anything: a result is read after the work is done. */
export const settle = async (turns = 20): Promise<void> => {
  for (let i = 0; i < turns; i++) await new Promise<void>((resolve) => setImmediate(resolve));
};
/** Waits, a turn at a time, until `cond` holds; fails the test after many turns instead of hanging. */
export async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 2000 && !cond(); i++) await new Promise<void>((resolve) => setImmediate(resolve));
  if (!cond()) throw new Error('condition never held');
}
/** Waits for the pass while releasing every call as it arrives. */
export async function finish<T>(pass: Promise<T>, release: () => void): Promise<T> {
  let done = false;
  void pass.then(
    () => (done = true),
    () => (done = true),
  );
  while (!done) {
    release();
    await tick();
  }
  return pass;
}

/**
 * A stored decision record: one mined from the first commit of `seed`, on `src/queue.ts`, not yet judged against the code.
 * A test overrides what it asserts on; a file whose tests lean on other defaults wraps this and says which.
 */
export const decisionRecord = (over: Partial<Decision> = {}): Decision => ({
  id: 'd1',
  episode: `commit:${SHA1}`,
  title: 'Use SQLite for the queue',
  statement: 'The queue is stored in SQLite.',
  reason: 'It ships with Node.',
  alternatives: ['Redis'],
  kind: 'architecture',
  anchors: ['src/queue.ts'],
  evidence: [{ ref: ref(SHA1), quote: 'We chose SQLite instead of Redis' }],
  status: 'unknown',
  decidedAt: T,
  supersededBy: null,
  replaces: null,
  model: 'm',
  ...over,
});
