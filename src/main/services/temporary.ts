// A provider's temporary trouble (an overload, a rate limit) during a build stage: how long to wait, when to give up, and a wait that
// the stop button can end. Every stage that calls a model uses the same rules, so a build slows down and goes on instead of stopping.
// Nothing here reads a provider's text; the categories come from llm/errors.ts.

import { workEffectOf } from './account/work-effect';

/** A stage gives up on temporary trouble only after this long with no call that got an answer. */
export const TEMPORARY_GIVE_UP_MS = 10 * 60_000;

const NUMBER_WORDS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
];

/** A whole number of minutes as a sentence says it ("ten minutes"); digits above twelve. */
export function minutesText(ms: number): string {
  const n = Math.round(ms / 60_000);
  const word = NUMBER_WORDS[n] ?? String(n);
  return `${word} minute${n === 1 ? '' : 's'}`;
}

/** TEMPORARY_GIVE_UP_MS as the stop messages say it. */
export const TEMPORARY_GIVE_UP_TEXT = minutesText(TEMPORARY_GIVE_UP_MS);
/** The first wait after temporary trouble with no retry-after from the provider; each further one doubles it up to the cap. */
export const BACKOFF_START_MS = 5_000;
export const BACKOFF_CAP_MS = 60_000;
/** No wait is shorter: a retry-after of zero would otherwise repeat the call at once for as long as the provider keeps saying it. */
export const MIN_WAIT_MS = 1_000;
/** The longest a provider's own retry-after is believed. */
const RETRY_AFTER_CAP_MS = 5 * 60_000;

/**
 * A call that timed out, or whose reply broke off after it began, is tried again this many times, per piece of work, and
 * then ends with that reason: such a call may be a large one, and each try is billed.
 */
export const MAX_TIMEOUT_RETRIES = 2;

/** The error categories that mean "try again later": the work is fine, the provider is busy or limiting, or the connection dropped. */
export function isTemporary(
  category: string | undefined,
): category is 'overloaded' | 'rate limit' | 'network' | 'account:rate_limited' {
  return (
    category === 'overloaded' ||
    category === 'rate limit' ||
    category === 'network' ||
    workEffectOf(category) === 'wait'
  );
}

/**
 * Whether a call that failed with `category` is waited for and tried again: always for a temporary category, and for a timeout
 * or a connection that dropped once the reply had begun (`began`) only until `key` (the piece of work) has had
 * MAX_TIMEOUT_RETRIES retries. `tries` counts those per key.
 */
export function mayWait(
  category: string | null | undefined,
  key: string,
  tries: Map<string, number>,
  began = false,
): boolean {
  if (category === undefined || category === null) return false;
  const counted = category === 'timeout' || (category === 'network' && began);
  if (isTemporary(category) && !counted) return true;
  if (!counted) return false;
  const n = (tries.get(key) ?? 0) + 1;
  tries.set(key, n);
  return n <= MAX_TIMEOUT_RETRIES;
}

/** The time, the waiting and the randomness a stage uses, so a test can replace them. */
export interface Clock {
  now(): number;
  /** Resolves after `ms`, or at once when the signal fires. Never rejects. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  /** 0 to 1. */
  random(): number;
}

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

export const realClock: Clock = { now: () => Date.now(), sleep: abortableSleep, random: Math.random };

/** The wait before try number `attempt` (0 first): the provider's retry-after when it gave one, else 5 s doubling to 60 s, cut by up to half by jitter. */
export function backoffDelay(attempt: number, retryAfter: number | undefined, random: number): number {
  if (retryAfter !== undefined) return Math.min(Math.max(MIN_WAIT_MS, retryAfter), RETRY_AFTER_CAP_MS);
  const base = Math.min(BACKOFF_CAP_MS, BACKOFF_START_MS * 2 ** Math.min(attempt, 10));
  return Math.round(base * (0.5 + 0.5 * random));
}

/**
 * One stage's temporary trouble. `failed()` says how long to wait before the work is tried again, or null when the stage has had no
 * answer for TEMPORARY_GIVE_UP_MS; `progress()` is called when any call gets an answer and starts the clock and the waits over.
 * Failures that arrive while a pause is already running (a burst) share it and do not make the next wait longer.
 */
export class TemporaryTrouble {
  private lastProgress: number;
  private attempt = 0;
  private pauseUntil = 0;

  constructor(private readonly clock: Clock) {
    this.lastProgress = clock.now();
  }

  progress(): void {
    this.lastProgress = this.clock.now();
    this.attempt = 0;
  }

  failed(retryAfter?: number): { waitMs: number; first: boolean } | null {
    const now = this.clock.now();
    if (now - this.lastProgress >= TEMPORARY_GIVE_UP_MS) return null;
    if (now < this.pauseUntil) return { waitMs: this.pauseUntil - now, first: false };
    const waitMs = backoffDelay(this.attempt, retryAfter, this.clock.random());
    // The provider's own figure does not count as a step of the doubling.
    if (retryAfter === undefined) this.attempt += 1;
    this.pauseUntil = now + waitMs;
    return { waitMs, first: true };
  }

  /** How long the stage must still wait before it starts a call. */
  waitMs(): number {
    return Math.max(0, this.pauseUntil - this.clock.now());
  }
}

/**
 * How many calls a stage has open at once. It starts at the top. A burst of temporary trouble halves it, never below one, and
 * after as many answers in a row as it stands at, it goes up by one again, never above the top. Each halving begins a new
 * round, and only the answers to calls started in the present round count: a call that was already open says nothing of
 * how many the provider takes now.
 */
export class CallLimit {
  private present: number;
  private inRow = 0;
  private halvings = 0;

  constructor(private top: number) {
    this.present = top;
  }

  get now(): number {
    return this.present;
  }

  /** Read as a call starts, and handed back with its answer. */
  get round(): number {
    return this.halvings;
  }

  /** A call started in `round` got an answer. */
  answered(round: number): void {
    if (round !== this.halvings || this.present >= this.top || ++this.inRow < this.present) return;
    this.present += 1;
    this.inRow = 0;
  }

  /** A call started in `round` met temporary trouble; `first` is true for the one that began the burst. */
  troubled(first: boolean, round: number): void {
    this.inRow = 0;
    // A refused call of an older round was made under the number that has been halved since: it halves no more.
    if (!first || round !== this.halvings) return;
    this.halvings += 1;
    this.present = Math.max(1, Math.floor(this.present / 2));
  }

  /** A higher top while the stage runs: a number at the old top goes to it at once, one below climbs there. */
  raise(top: number): void {
    if (top <= this.top) return;
    if (this.present === this.top) this.present = top;
    this.top = top;
  }
}
