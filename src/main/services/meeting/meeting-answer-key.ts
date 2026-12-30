import type { TranscriptTail } from '../../brain/meeting/transcript';
import { ASK_REPLACED, type MeetingDeps } from './meeting-types';
import type { QuestionDetector } from './meeting-questions';

/** What the Answer key's question call needs from the meeting it belongs to. */
export interface AnswerKeyHost {
  readonly project: string;
  readonly tail: TranscriptTail;
  readonly questions: Pick<QuestionDetector, 'writtenFor' | 'answered' | 'pressed'>;
  /** This meeting is the current one and listening. */
  listening(): boolean;
  /** The question call got through. */
  works?(): void;
}

/** The question call of the Answer key: the question written out over everything just heard. */
export class AnswerKey {
  /** The calls in flight, so a later press can replace the earlier one and the end of the meeting can stop them all. */
  private readonly aborts = new Map<AbortController, { replaced: boolean }>();

  constructor(
    private readonly host: AnswerKeyHost,
    private readonly questionCall: MeetingDeps['questionCall'],
  ) {}

  /**
   * The question call over everything just heard, which is told not to reply SKIP. The written-out question; null when there is no call, it
   * fails, says SKIP or takes longer than `ms`: the caller then uses the turn as it was heard. ASK_REPLACED when a later press took
   * this one's place.
   */
  async writeOut(ms: number): Promise<string | null | typeof ASK_REPLACED> {
    const { host, questionCall } = this;
    host.questions.pressed();
    if (!questionCall) return null;
    const turns = host.tail.turns().map((x) => ({ speaker: x.speaker, text: x.text }));
    if (turns.length === 0) return null;
    // A question already written for the turn that is last now, with the same words, is the answer of this call too.
    const last = host.tail.turns().at(-1);
    const written = last ? host.questions.writtenFor(last) : null;
    if (written !== null) return written;
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), ms);
    const mine = { replaced: false };
    for (const [older, state] of this.aborts) {
      state.replaced = true; // a second press replaces the first
      older.abort();
    }
    this.aborts.set(limit, mine);
    try {
      // The limit is enforced here as well as by the call: a call that ignores its signal still cannot keep the Answer key waiting.
      const over = new Promise<null>((resolve) =>
        limit.signal.addEventListener('abort', () => resolve(null), { once: true }),
      );
      const out = await Promise.race([
        questionCall(
          { kind: 'answer-key', projectId: host.project, turns, answered: host.questions.answered() },
          limit.signal,
        ),
        over,
      ]);
      if (mine.replaced && host.listening()) return ASK_REPLACED;
      if (out === null || limit.signal.aborted || !host.listening()) return null;
      if (out.ok) host.works?.();
      return out.ok && out.result.kind === 'question' ? out.result.text : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      this.aborts.delete(limit);
    }
  }

  /** At the end: every call out is stopped. */
  release(): void {
    for (const c of this.aborts.keys()) c.abort();
    this.aborts.clear();
  }
}
