import type { Speaker } from '../../../shared/types';
import { QUESTION_CALL_ANSWERED, type QuestionCallMode } from '../../brain/meeting/question-call';
import { checkQuestion } from '../../brain/meeting/question-rules';
import { MAX_QUERY_CHARS, type TranscriptTail } from '../../brain/meeting/transcript';
import type { Problem } from '../ask/answer-runner';
import type { EarlyAnswer } from './early-answer';
import { AUTO_DEDUP_MIN_COS, AUTO_DEDUP_WINDOW_MS, QUESTION_CALL_MIN_WORDS, type MeetingDeps } from './meeting-types';
import type { QuestionCallOutcome } from './question-call';

/** How the question call is to treat a turn of the other side, from the rules that read its text; null when there is no call (small talk, or too short to judge). */
function callModeFor(text: string): QuestionCallMode | null {
  const verdict = checkQuestion(text);
  if (verdict === 'smalltalk') return null;
  if (verdict === 'ask') return 'ask';
  return text.split(/\s+/).filter((w) => w !== '').length < QUESTION_CALL_MIN_WORDS ? null : 'unsure';
}

/** The words of a turn without case, punctuation or spacing: two readings of a turn are the same words when these are equal. */
export function normalisedWords(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The last detected question, held until the overlay takes it or a manual Ask replaces it. In memory only. */
export interface HeldQuestion {
  query: string;
  heard: string[];
  at: number;
  early?: EarlyAnswer;
}

interface EarlyWork {
  index: number;
  /** The words of the turn at the signal, normalised. */
  words: string;
  /** Aborts the question call and the making of its vector; the call is the meeting's current one while it is out. */
  abort: AbortController;
  /** True once Deepgram's early end-of-turn signal (`eager`) arrived for these words (false while triggered only by a mid-turn `?`). */
  eagerSeen: boolean;
  /** The call has returned a verdict, and what it wrote has been checked for a repeat. */
  callDone: boolean;
  /** It returned no verdict (it failed): the turn is judged at its end as any turn. */
  failed?: boolean;
  /** The turn ended with the same words while the call was out or the answer was held. */
  confirmed: boolean;
  /** The question the call wrote and the answer started for it, when it wrote one. */
  written: { query: string; heard: string[]; vector: Float32Array | null; answer: EarlyAnswer | null } | null;
}

interface AskedQuestion {
  at: number;
  query: string;
  words: string;
  vector: Float32Array | null;
}

function cosineDot(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/** What the detector needs from the meeting it belongs to. */
export interface DetectorHost {
  readonly project: string;
  readonly tail: TranscriptTail;
  /** This meeting is the current one and listening. */
  listening(): boolean;
  /** Automatic answers may go out now; false also pauses them for the rest of the meeting (MeetingRun.autoHolds). */
  autoHolds(): boolean;
  /** A question check failed for a cause the person has to act on. */
  problem?(p: Problem): void;
  /** A question check got through. */
  works?(): void;
}

export type DetectorDeps = Pick<
  MeetingDeps,
  'questionCall' | 'questionVector' | 'autoAnswer' | 'startEarlyAnswer' | 'onAutoQuestion' | 'now' | 'windowChars'
>;

/** Finds the questions of the other side for automatic answers: a question call for each turn, started at a question mark, at the early signal or at the end of the turn, and again when other words follow. */
export class QuestionDetector {
  /** The last detected question, held until the overlay takes it or a manual Ask replaces it. In memory only. */
  private held: HeldQuestion | null = null;
  /**
   * Work started before one turn of the other side has ended, at a question mark or at the speech service's early signal: its question
   * call, and the answer started once that call wrote a question and the early signal, or the end of the turn, has come. Nothing of it is
   * shown until the turn ends with the same words; `resumed`, other words, a newer turn, a change of answer destination, a manual Ask and the end of the meeting all drop it. In memory only.
   */
  private early: EarlyWork | null = null;
  /** The question call in flight for automatic answers, if any. A newer finished turn of the other side aborts it; the end and a manual Ask abort it too. */
  private callAbort: AbortController | null = null;
  /** The last question the question call wrote out, for the turn it judged, so the Answer key need not ask again for that turn. In memory only. */
  private lastWritten: { speaker: Speaker; index: number; words: string; question: string } | null = null;
  /**
   * The heard questions of the last AUTO_DEDUP_WINDOW_MS that were answered or are being answered, oldest first: what the question call is
   * told, and what a repeat is told by. One whose answer never came is taken out again. In memory only.
   */
  private asked: AskedQuestion[] = [];
  /** Vector from the last auto-question published, paired when noteAsked() records it moments later. In memory only. */
  private lastAutoVector: { words: string; vector: Float32Array | null } | null = null;

  constructor(
    private readonly host: DetectorHost,
    private readonly deps: DetectorDeps,
  ) {}

  /**
   * More words of an open turn of the other side. Work started for fewer words ends. A question mark starts the question call
   * early (saving its rewrite latency), while holding the expensive early answer until the speech service's early end-of-turn
   * signal (`eager`) or the end of the turn arrives. A call still out for another turn is left to finish.
   */
  heard(turnIndex: number): void {
    const turn = this.host.tail.turns().find((x) => x.speaker === 'others' && x.index === turnIndex);
    if (!turn || turn.final) return;
    if (this.early?.index === turnIndex && normalisedWords(turn.text) !== this.early.words) this.cancelEarly();
    if (!turn.text.endsWith('?') || (this.callAbort && this.early?.index !== turnIndex)) return;
    this.launchQuestionCall(turnIndex, true, false);
  }

  /** The speech service's early end-of-turn signal for a turn of the other side. */
  eager(turnIndex: number): void {
    const early = this.early;
    if (early && early.index === turnIndex) {
      const turn = this.host.tail.turns().find((x) => x.speaker === 'others' && x.index === turnIndex);
      if (turn && normalisedWords(turn.text) === early.words) {
        early.eagerSeen = true;
        if (
          early.written &&
          !early.written.answer &&
          !early.confirmed &&
          this.host.listening() &&
          this.deps.autoAnswer?.() &&
          this.host.autoHolds()
        ) {
          try {
            early.written.answer =
              this.deps.startEarlyAnswer?.({
                projectId: this.host.project,
                query: early.written.query,
                heard: early.written.heard,
              }) ?? null;
          } catch {
            early.written.answer = null;
          }
        }
        return;
      }
    }
    this.launchQuestionCall(turnIndex, true, true);
  }

  /** The other side carried on: the early work for that turn is dropped; nothing was shown, so nothing needs explaining. */
  resumed(turnIndex: number): void {
    if (this.early?.index === turnIndex) this.cancelEarly();
  }

  /** A turn of the other side has ended: the early work for it is the answer when the words are the same, else it is dropped and the turn is judged as any turn. */
  finalTurn(turnIndex: number): void {
    const early = this.early;
    if (early && early.index === turnIndex) {
      const turn = this.host.tail.turns().find((x) => x.speaker === 'others' && x.index === turnIndex);
      if (turn && normalisedWords(turn.text) === early.words) return this.confirmEarly(early);
      this.cancelEarly();
    }
    this.launchQuestionCall(turnIndex, false, false);
  }

  /** The held question, once. */
  takeHeld(): HeldQuestion | null {
    const held = this.held;
    this.held = null;
    return held;
  }

  /** Forgets the question that is waiting for the bar, and stops the answer that was started for it. */
  dropHeld(): void {
    const p = this.held;
    this.held = null;
    p?.early?.cancel();
  }

  abortCall(): void {
    const c = this.callAbort;
    this.callAbort = null;
    c?.abort();
    this.cancelEarly(); // work started at an early signal goes with it
  }

  /** Drops the work started at an early signal: aborts its call and cancels its answer. Nothing was shown, so nothing is said. */
  cancelEarly(): void {
    const e = this.early;
    this.early = null;
    if (!e) return;
    if (this.callAbort === e.abort) this.callAbort = null;
    e.abort.abort();
    e.written?.answer?.cancel();
  }

  /**
   * An answer is being started for this question (heard questions only, typed ones never come here). What is returned takes it back:
   * to be called when no answer came, so that the question is answered when it is asked again.
   */
  noteAsked(query: string): () => void {
    const words = normalisedWords(query);
    const vector = this.lastAutoVector?.words === words ? this.lastAutoVector.vector : null;
    if (this.lastAutoVector?.words === words) this.lastAutoVector = null;
    const mine: AskedQuestion = { at: this.deps.now(), query, words, vector };
    this.asked = [...this.recentlyAsked(), mine];
    return () => {
      this.asked = this.asked.filter((q) => q !== mine);
    };
  }

  /** The last questions answered or being answered within AUTO_DEDUP_WINDOW_MS, oldest first. */
  answered(): string[] {
    return this.recentlyAsked()
      .slice(-QUESTION_CALL_ANSWERED)
      .map((q) => q.query);
  }

  private recentlyAsked(): AskedQuestion[] {
    const since = this.deps.now() - AUTO_DEDUP_WINDOW_MS;
    return this.asked.filter((q) => q.at >= since);
  }

  /** The question already written out for this turn with these words, or null. */
  writtenFor(turn: { speaker: Speaker; index: number; text: string }): string | null {
    const w = this.lastWritten;
    return w && turn.speaker === w.speaker && turn.index === w.index && normalisedWords(turn.text) === w.words
      ? w.question
      : null;
  }

  /** At the end: the held question with its answer, then every call out. */
  release(): void {
    this.dropHeld();
    this.abortCall();
    this.asked = [];
    this.lastAutoVector = null;
  }

  /** True when the same question, by its words or its meaning, was answered or is being answered since AUTO_DEDUP_WINDOW_MS ago. */
  private isDuplicate(query: string, vector: Float32Array | null): boolean {
    const words = normalisedWords(query);
    for (const r of this.recentlyAsked()) {
      if (words !== '' && r.words === words) return true;
      if (vector && r.vector && cosineDot(vector, r.vector) >= AUTO_DEDUP_MIN_COS) return true;
    }
    return false;
  }

  /**
   * Starts the question call for one turn of the other side, when automatic answers may run now and the rules do not call it small talk or
   * too short. A newer turn ends the call in flight. Before the end of the turn (`early`) the call's question is held until the turn ends
   * with the same words. Never throws into the meeting, and nothing about the turn is logged.
   */
  private launchQuestionCall(turnIndex: number, early: boolean, fromEager: boolean): void {
    try {
      if (!this.deps.autoAnswer?.() || !this.host.autoHolds() || !this.deps.questionCall) return;
      const all = this.host.tail.turns();
      const at = all.findIndex((x) => x.speaker === 'others' && x.index === turnIndex);
      const mode = at < 0 ? null : callModeFor(all[at].text);
      if (at < 0 || mode === null) return;
      const words = normalisedWords(all[at].text);
      if (early && this.early?.index === turnIndex && this.early.words === words) return; // the same signal again: already under way
      this.abortCall();
      const mine = new AbortController();
      this.callAbort = mine;
      const work: EarlyWork | null = early
        ? {
            index: turnIndex,
            words,
            abort: mine,
            eagerSeen: fromEager,
            callDone: false,
            confirmed: false,
            written: null,
          }
        : null;
      if (work) this.early = work;
      const call = this.deps.questionCall(
        {
          projectId: this.host.project,
          turns: all.slice(0, at + 1).map((x) => ({ speaker: x.speaker, text: x.text })),
          answered: this.answered(),
          mode,
          mustAnswer: false,
        },
        mine.signal,
      );
      const done = (out: QuestionCallOutcome): void => {
        // Said even when a newer turn has replaced this call: the next check would fail the same way.
        if (out.ok) this.host.works?.();
        else if (out.problem) this.host.problem?.(out.problem);
        if (work) void this.earlyQuestionWritten(work, out);
        else void this.questionWritten(mine, { speaker: 'others', index: turnIndex }, out);
      };
      void Promise.resolve(call).then(done, () => done({ ok: false, reason: 'failed' }));
    } catch {
      // a failed call is a missed automatic answer, never a broken meeting
    }
  }

  /** The question call started at the early signal is back. A question that is not a repeat starts the answer once `eager` or `end` has arrived; a skip is final for this turn, a failure is not. */
  private async earlyQuestionWritten(early: EarlyWork, out: QuestionCallOutcome): Promise<void> {
    try {
      if (this.early !== early) return; // dropped: the speaker carried on, a newer turn, or the end
      if (early.abort.signal.aborted || !this.host.listening()) return this.cancelEarly();
      if (!out.ok) {
        if (this.callAbort === early.abort) this.callAbort = null;
        early.callDone = true;
        early.failed = true;
        if (early.confirmed) this.judgeAfterFailure(early);
        return;
      }
      if (out.result.kind !== 'question') {
        if (this.callAbort === early.abort) this.callAbort = null;
        early.callDone = true;
        if (early.confirmed) this.early = null;
        return; // not asked again for this turn when it ends with the same words
      }
      if (!this.deps.autoAnswer?.() || !this.host.autoHolds()) return this.cancelEarly();
      const judged = { speaker: 'others' as Speaker, index: early.index };
      const turn = this.host.tail.turns().find((x) => x.speaker === judged.speaker && x.index === judged.index);
      // The turn moved on while the call was out: what was asked is not what is being said, and the final turn will be judged as any turn.
      if (!turn || normalisedWords(turn.text) !== early.words) return this.cancelEarly();
      const heard = this.host.tail.forAsk(this.deps.windowChars(), judged)?.heard;
      if (!heard) return this.cancelEarly();
      const query = out.result.text.slice(-MAX_QUERY_CHARS).toWellFormed();
      if (this.isDuplicate(query, null)) {
        if (this.callAbort === early.abort) this.callAbort = null;
        early.callDone = true;
        if (early.confirmed) this.early = null;
        return;
      }
      let vector: Float32Array | null = null;
      if (this.deps.questionVector) {
        vector = await Promise.resolve()
          .then(() => this.deps.questionVector!(query, early.abort.signal))
          .catch(() => null);
        if (this.early !== early) return;
        if (early.abort.signal.aborted || !this.host.listening()) return this.cancelEarly();
        if (!this.deps.autoAnswer?.() || !this.host.autoHolds()) return this.cancelEarly();
        const turnAfter = this.host.tail.turns().find((x) => x.speaker === judged.speaker && x.index === judged.index);
        if (!turnAfter || normalisedWords(turnAfter.text) !== early.words) return this.cancelEarly();
        if (this.isDuplicate(query, vector)) {
          if (this.callAbort === early.abort) this.callAbort = null;
          early.callDone = true;
          if (early.confirmed) this.early = null;
          return;
        }
      }
      if (this.callAbort === early.abort) this.callAbort = null;
      early.callDone = true;
      this.lastWritten = { ...judged, words: early.words, question: out.result.text };
      let answer: EarlyAnswer | null = null;
      if (early.eagerSeen || early.confirmed) {
        try {
          answer = this.deps.startEarlyAnswer?.({ projectId: this.host.project, query, heard }) ?? null;
        } catch {
          answer = null; // no early answer: it starts when the turn ends
        }
      }
      early.written = { query, heard, vector, answer };
      if (early.confirmed) this.publishEarly(early);
    } catch {
      // a failed notification is a missed automatic answer, never a broken meeting
    }
  }

  /** The turn ended with the same words as at the early signal. */
  private confirmEarly(early: EarlyWork): void {
    early.confirmed = true;
    if (early.written) this.publishEarly(early);
    else if (early.failed) this.judgeAfterFailure(early);
    else if (early.callDone) this.early = null; // the call said skip: that is its answer for this turn
    // else the call is still out: earlyQuestionWritten publishes when it returns
  }

  /** The early work brought no verdict and its turn has ended: it is judged as any finished turn. */
  private judgeAfterFailure(early: EarlyWork): void {
    this.early = null;
    this.launchQuestionCall(early.index, false, false);
  }

  /** The held question becomes the detected question: the bar is told, and asks for it through the same pipeline as the hotkey. */
  private publishEarly(early: EarlyWork): void {
    const w = early.written;
    if (this.early !== early || !w) return;
    // The setting and the destination are looked at again, as late as possible before the bar is told.
    if (!this.deps.autoAnswer?.() || !this.host.autoHolds()) return this.cancelEarly();
    this.early = null;
    this.dropHeld();
    this.lastAutoVector = { words: normalisedWords(w.query), vector: w.vector };
    this.held = { query: w.query, heard: w.heard, at: this.deps.now(), ...(w.answer ? { early: w.answer } : {}) };
    this.deps.onAutoQuestion?.();
  }

  /** The question call of an automatic answer is back. Only the call still current for this meeting counts; a skip, a repeat or a failure does nothing. */
  private async questionWritten(
    mine: AbortController,
    judged: { speaker: Speaker; index: number },
    out: QuestionCallOutcome,
  ): Promise<void> {
    try {
      if (this.callAbort !== mine) return; // replaced by a newer turn, or ended
      if (mine.signal.aborted || !this.host.listening()) {
        this.callAbort = null;
        return;
      }
      if (!out.ok || out.result.kind !== 'question') {
        this.callAbort = null;
        return;
      }
      // The setting and the destination are looked at again: either may have changed while the call was out.
      if (!this.deps.autoAnswer?.() || !this.host.autoHolds()) {
        this.callAbort = null;
        return;
      }
      // The tail ends at the turn that was judged: turns said while the call was out (yours or short ones) come after the question, never before it.
      const heard = this.host.tail.forAsk(this.deps.windowChars(), judged)?.heard;
      if (!heard) {
        this.callAbort = null;
        return; // the judged turn is gone from the tail: there is nothing to answer it against
      }
      const query = out.result.text.slice(-MAX_QUERY_CHARS).toWellFormed();
      if (this.isDuplicate(query, null)) {
        this.callAbort = null;
        return;
      }
      let vector: Float32Array | null = null;
      if (this.deps.questionVector) {
        vector = await Promise.resolve()
          .then(() => this.deps.questionVector!(query, mine.signal))
          .catch(() => null);
        if (this.callAbort !== mine) return;
        if (mine.signal.aborted || !this.host.listening() || !this.deps.autoAnswer?.() || !this.host.autoHolds()) {
          this.callAbort = null;
          return;
        }
        if (this.isDuplicate(query, vector)) {
          this.callAbort = null;
          return;
        }
      }
      this.callAbort = null;
      this.lastWritten = {
        ...judged,
        words: normalisedWords(
          this.host.tail.turns().find((x) => x.speaker === judged.speaker && x.index === judged.index)?.text ?? '',
        ),
        question: out.result.text,
      };
      this.dropHeld();
      this.lastAutoVector = { words: normalisedWords(query), vector };
      this.held = { query, heard, at: this.deps.now() };
      this.deps.onAutoQuestion?.();
    } catch {
      if (this.callAbort === mine) this.callAbort = null;
      // a failed notification is a missed automatic answer, never a broken meeting
    }
  }
}
