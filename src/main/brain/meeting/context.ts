// What the meeting's talk is about right now, in memory only. No model call, no disk, no log: the owner supplies the
// topic search and drops the object at Stop. Speech is untrusted data and is only ever counted and searched; it is never
// executed or followed.

/** How many of the latest final turns make up one topic search. */
export const TOPIC_TURNS = 6;
/** What the best and the second match of a search add to their topic's score. */
export const SCORE_BEST = 1.0;
export const SCORE_SECOND = 0.6;
/** A score never goes above this, so a topic talked about for long still leaves after a few turns that miss it. */
export const SCORE_CAP = 1.0;
/** Every other tracked topic's score is multiplied by this on each update. */
export const DECAY = 0.7;
/** A topic becomes active at this score and stops being active below ACTIVE_LEAVE, where it is also forgotten. */
export const ACTIVE_ENTER = 0.6;
export const ACTIVE_LEAVE = 0.3;
/** The most topics shown at once. */
export const MAX_ACTIVE_TOPICS = 3;
/** A gap counts for at most this many topics. */
export const GAP_TOPICS = 3;
/** One turn's text is cut to this many characters before it is kept. */
const MAX_TURN_CHARS = 2_000;

export interface TopicHit {
  id: string;
  title: string;
}

export interface ActiveTopic {
  ids: string[];
  titles: string[];
}

export type GapReason = 'thin' | 'none' | 'not-shown';

export interface Gaps {
  total: number;
  answers: number;
  byTopic: Record<string, number>;
}

/** Does a topic with this score show? It enters at ACTIVE_ENTER and stays down to ACTIVE_LEAVE. */
export function nextActive(score: number, wasActive: boolean): boolean {
  return wasActive ? score >= ACTIVE_LEAVE : score >= ACTIVE_ENTER;
}

interface Tracked {
  title: string;
  score: number;
  active: boolean;
  /** Update number of the last time a search matched this topic. */
  seen: number;
}

const clip = (raw: string): string => raw.slice(0, MAX_TURN_CHARS).toWellFormed();

/**
 * What the meeting's talk is about right now. An update whose search returns a promise holds every later update behind it
 * until the promise settles, so the updates apply in the order they arrived. A search that never resolves therefore holds
 * the queue until `clear()` drops it: callers must cap the search themselves (the service caps it at 500 ms, MEANING_MS).
 */
export class MeetingContext {
  private topics = new Map<string, Tracked>();
  private tick = 0;
  /** The last TOPIC_TURNS final turns, oldest first. */
  private finals: string[] = [];
  private gapTotal = 0;
  private answerCount = 0;
  private gapTopics = new Map<string, number>();
  /** An update whose search has not answered yet: every later update waits behind it, so they apply in arrival order. */
  private busy = false;
  private queue: string[] = [];
  /** Bumped by clear(): an update that was waiting then changes nothing. */
  private epoch = 0;
  private idle: Array<() => void> = [];

  /**
   * `search` returns topic matches for a text, best first, at once or as a promise. A search that throws or rejects leaves
   * the state as it was. `onAsyncChange` is told when an update that waited changed the shown topics; it carries no text.
   */
  constructor(
    private readonly search: (text: string) => TopicHit[] | Promise<TopicHit[]>,
    private readonly onAsyncChange?: () => void,
  ) {}

  /** A turn that has ended (either side) moves the topics. A turn still being spoken is not given. */
  onFinalTurn(turnText: string): void {
    if (this.busy) {
      this.queue.push(turnText);
      return;
    }
    this.handle(turnText);
  }

  /** Resolves when no update is waiting (at once when none is), or when clear() drops what was waiting. */
  settled(): Promise<void> {
    if (!this.busy) return Promise.resolve();
    return new Promise((resolve) => this.idle.push(resolve));
  }

  private release(): void {
    const waiting = this.idle;
    this.idle = [];
    for (const resolve of waiting) resolve();
  }

  private drain(): void {
    while (!this.busy) {
      const next = this.queue.shift();
      if (next === undefined) break;
      this.handle(next);
    }
    if (!this.busy) this.release();
  }

  private handle(turnText: string): void {
    const text = clip(turnText);
    const finals = [...this.finals, text].slice(-TOPIC_TURNS);
    let found: TopicHit[] | Promise<TopicHit[]>;
    try {
      found = this.search(finals.join(' '));
    } catch {
      return;
    }
    if (Array.isArray(found)) {
      this.applyFinal(finals, found.slice(0, 2));
      return;
    }
    this.busy = true;
    const epoch = this.epoch;
    void Promise.resolve(found).then(
      (hits) => this.finishWaiting(epoch, finals, Array.isArray(hits) ? hits.slice(0, 2) : null),
      () => this.finishWaiting(epoch, finals, null),
    );
  }

  private finishWaiting(epoch: number, finals: string[], top: TopicHit[] | null): void {
    if (epoch !== this.epoch) return; // cleared while waiting: nothing is applied
    const before = JSON.stringify(this.activeTopic().titles);
    this.busy = false;
    if (top) this.applyFinal(finals, top);
    this.drain();
    if (epoch === this.epoch && JSON.stringify(this.activeTopic().titles) !== before) {
      try {
        this.onAsyncChange?.();
      } catch {
        // a failed notice changes nothing
      }
    }
  }

  private applyFinal(finals: string[], top: TopicHit[]): void {
    this.finals = finals;
    this.score(top);
  }

  activeTopic(): ActiveTopic {
    const shown = [...this.topics.entries()]
      .filter(([, t]) => t.active)
      .sort(([, a], [, b]) => b.score - a.score || b.seen - a.seen)
      .slice(0, MAX_ACTIVE_TOPICS);
    return { ids: shown.map(([id]) => id), titles: shown.map(([, t]) => t.title) };
  }

  recordGap(g: { topicIds: readonly string[]; reason: GapReason }): void {
    this.gapTotal++;
    for (const id of new Set(g.topicIds.slice(0, GAP_TOPICS)))
      this.gapTopics.set(id, (this.gapTopics.get(id) ?? 0) + 1);
  }

  /** Every meeting answer, gap or not. */
  recordAnswer(): void {
    this.answerCount++;
  }

  gaps(): Gaps {
    return { total: this.gapTotal, answers: this.answerCount, byTopic: Object.fromEntries(this.gapTopics) };
  }

  clear(): void {
    this.epoch++;
    this.busy = false;
    this.queue = [];
    this.release();
    this.topics.clear();
    this.tick = 0;
    this.finals = [];
    this.gapTotal = 0;
    this.answerCount = 0;
    this.gapTopics.clear();
  }

  private score(top: readonly TopicHit[]): void {
    this.tick++;
    const hit = new Map<string, TopicHit>();
    top.forEach((h) => hit.set(h.id, hit.get(h.id) ?? h));
    for (const [id, t] of this.topics) if (!hit.has(id)) t.score *= DECAY;
    let rank = 0;
    for (const [id, h] of hit) {
      const t = this.topics.get(id) ?? { title: h.title, score: 0, active: false, seen: 0 };
      t.title = h.title;
      t.score = Math.min(SCORE_CAP, t.score + (rank === 0 ? SCORE_BEST : SCORE_SECOND));
      t.seen = this.tick;
      this.topics.set(id, t);
      rank++;
    }
    for (const [id, t] of this.topics) {
      t.active = nextActive(t.score, t.active);
      if (t.score < ACTIVE_LEAVE) this.topics.delete(id);
    }
  }
}
