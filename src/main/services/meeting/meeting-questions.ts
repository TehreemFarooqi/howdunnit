import type { Speaker } from '../../../shared/types';
import { QUESTION_CALL_ANSWERED } from '../../brain/meeting/question-call';
import { checkQuestion, judgedPart } from '../../brain/meeting/question-rules';
import { MAX_QUERY_CHARS, type TranscriptTail } from '../../brain/meeting/transcript';
import type { Problem } from '../ask/answer-runner';
import type { EarlyAnswer } from './early-answer';
import { AUTO_DEDUP_MIN_COS, AUTO_DEDUP_WINDOW_MS, QUESTION_CALL_MIN_WORDS, type MeetingDeps } from './meeting-types';
import { OpenPieces } from './open-piece';
import type { QuestionCallOutcome } from './question-call';

/** False for a turn of the other side the rules call small talk, or find too short to judge when they see no ask in it. */
function worthACall(text: string): boolean {
  const verdict = checkQuestion(text);
  if (verdict === 'smalltalk') return false;
  return verdict === 'ask' || text.split(/\s+/).filter((w) => w !== '').length >= QUESTION_CALL_MIN_WORDS;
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
  /** The call has returned a verdict, and what it wrote has been checked for a repeat. */
  callDone: boolean;
  /** It returned no verdict (it failed): the turn is judged at its end as any turn. */
  failed?: boolean;
  /** It found the words unfinished: they are held as a piece if the turn ends with them. */
  open?: boolean;
  /** The turn ended with the same words while the call was out or the answer was held. */
  confirmed: boolean;
  /** The question the call wrote and the answer started for it, when it wrote one. */
  written: { query: string; heard: string[]; vector: Float32Array | null; answer: EarlyAnswer | null } | null;
}

interface TurnRef {
  speaker: Speaker;
  index: number;
}

interface AskedQuestion {
  at: number;
  query: string;
  words: string;
  vector: Float32Array | null;
  /** The turn it was asked in, which the question call is told was answered; null when that is not known. */
  turn: TurnRef | null;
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
   * call, and the answer started when that call wrote a question that is not a repeat. Nothing of it is shown until the turn ends with the
   * same words; `resumed`, other words, a newer turn, a change of answer destination, a manual Ask and the end of the meeting all drop it. In memory only.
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
  /** Vector and turn of the last auto-question published, paired when noteAsked() records it moments later. In memory only. */
  private lastAuto: { words: string; vector: Float32Array | null; turn: TurnRef } | null = null;
  /** The other side's turns that came to their own end: one cut off with the audio does not, and is never judged. Numbers only. */
  private readonly ended = new Set<number>();
  /** The turn that was the other side's latest when the Answer key was pressed, until that question is noted. In memory only. */
  private pressedFor: TurnRef | null = null;
  /** The words of turns that broke off, kept for the next turn of the other side. */
  private readonly pieces = new OpenPieces();

  constructor(
    private readonly host: DetectorHost,
    private readonly deps: DetectorDeps,
  ) {}

  /**
   * More words of an open turn of the other side. Work started for fewer words ends. A question mark starts work as the early signal does:
   * the words of a question are complete about 0.3 s after its last sound, and the signal waits for silence (0.3 to 1.3 s; 7 spoken test
   * questions). A call still out for another turn is left to finish.
   */
  heard(turnIndex: number): void {
    this.noteSeen(turnIndex);
    const turn = this.host.tail.turns().find((x) => x.speaker === 'others' && x.index === turnIndex);
    if (!turn || turn.final) return;
    if (this.early?.index === turnIndex && normalisedWords(turn.text) !== this.early.words) this.cancelEarly();
    if (!turn.text.endsWith('?') || (this.callAbort && this.early?.index !== turnIndex)) return;
    this.launchQuestionCall(turnIndex, true);
  }

  /** The first words of a turn: the speech service sends empty updates for the next turn while nobody speaks, and those are not one. */
  private noteSeen(turnIndex: number): void {
    if (this.host.tail.turns().some((x) => x.speaker === 'others' && x.index === turnIndex))
      this.pieces.seen(turnIndex, this.deps.now());
  }

  /** The speech service's early end-of-turn signal for a turn of the other side. */
  eager(turnIndex: number): void {
    this.noteSeen(turnIndex);
    this.launchQuestionCall(turnIndex, true);
  }

  /** The other side carried on: the early work for that turn is dropped; nothing was shown, so nothing needs explaining. */
  resumed(turnIndex: number): void {
    if (this.early?.index === turnIndex) this.cancelEarly();
  }

  /** A turn of the other side has ended: the early work for it is the answer when the words are the same, else it is dropped and the turn is judged as any turn. */
  finalTurn(turnIndex: number): void {
    this.noteSeen(turnIndex);
    this.ended.add(turnIndex);
    const early = this.early;
    if (early && early.index === turnIndex) {
      const turn = this.host.tail.turns().find((x) => x.speaker === 'others' && x.index === turnIndex);
      if (turn && normalisedWords(turn.text) === early.words) return this.confirmEarly(early);
      this.cancelEarly();
    }
    this.launchQuestionCall(turnIndex, false);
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
    const auto = this.lastAuto?.words === words ? this.lastAuto : null;
    if (auto) this.lastAuto = null;
    const turn = auto?.turn ?? this.turnAsked(words);
    if (!auto) this.pressedFor = null;
    const mine: AskedQuestion = { at: this.deps.now(), query, words, vector: auto?.vector ?? null, turn };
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

  /** The Answer key was pressed: what it asks was said by now, whatever is said while the question is written out. */
  pressed(): void {
    const latest = this.host.tail
      .turns()
      .filter((x) => x.speaker === 'others')
      .at(-1);
    this.pressedFor = latest ? { speaker: latest.speaker, index: latest.index } : null;
  }

  /** The turn of a question the Answer key asks: the one it was already written out for, else the other side's latest at the press. */
  private turnAsked(words: string): TurnRef | null {
    const w = this.lastWritten;
    return w && normalisedWords(w.question) === words ? { speaker: w.speaker, index: w.index } : this.pressedFor;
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
    this.lastAuto = null;
    this.pressedFor = null;
    this.ended.clear();
    this.pieces.clear();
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
   * too short. A turn that takes the piece of an unfinished one is judged with those words in front, whatever the rules say. A newer turn
   * ends the call in flight. Before the end of the turn (`early`) the call's verdict is held until the turn ends with the same words.
   * Never throws into the meeting, and nothing about the turn is logged.
   */
  private launchQuestionCall(turnIndex: number, early: boolean): void {
    try {
      if (!this.deps.autoAnswer?.() || !this.host.autoHolds() || !this.deps.questionCall) return;
      const all = this.host.tail.turns();
      const at = all.findIndex((x) => x.speaker === 'others' && x.index === turnIndex);
      if (at < 0) return;
      const taken = this.pieces.before(turnIndex);
      if (!taken && !worthACall(all[at].text)) return;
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
            callDone: false,
            confirmed: false,
            written: null,
          }
        : null;
      if (work) this.early = work;
      const joined = [...(taken?.texts ?? []), all[at].text].join(' ');
      // A long turn is cut at its start, where the piece stands: it then says enough by itself, and the piece stays in the background.
      const piece = judgedPart(joined) === joined.replace(/\s+/g, ' ').trim() ? taken : null;
      const answered = this.recentlyAsked();
      const before = all
        .slice(0, at)
        .filter((x) => !(x.speaker === 'others' && piece?.indexes.includes(x.index)))
        .map((x) => ({
          speaker: x.speaker,
          text: x.text,
          answered: answered.some((q) => q.turn?.speaker === x.speaker && q.turn.index === x.index),
        }));
      const turn = piece ? joined : all[at].text;
      const call = this.deps.questionCall({ kind: 'turn', projectId: this.host.project, before, turn }, mine.signal);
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

  /** The question call started at the early signal is back. A question that is not a repeat starts the answer, held; a skip is final for this turn, a failure is not. */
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
        early.open = out.result.kind === 'open';
        if (early.confirmed) this.settleEarly(early);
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
        if (early.confirmed) this.settleEarly(early);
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
          if (early.confirmed) this.settleEarly(early);
          return;
        }
      }
      if (this.callAbort === early.abort) this.callAbort = null;
      early.callDone = true;
      this.lastWritten = { ...judged, words: early.words, question: out.result.text };
      let answer: EarlyAnswer | null = null;
      try {
        answer = this.deps.startEarlyAnswer?.({ projectId: this.host.project, query, heard }) ?? null;
      } catch {
        answer = null; // no early answer: it starts when the turn ends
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
    else if (early.callDone) this.settleEarly(early); // nothing to publish: that is its verdict for this turn
    // else the call is still out: earlyQuestionWritten publishes when it returns
  }

  /** The turn has ended and its early verdict starts no answer: unfinished words are kept, anything else is done with. */
  private settleEarly(early: EarlyWork): void {
    this.early = null;
    if (early.open) this.holdPiece(early.index);
    else this.pieces.drop(early.index);
  }

  /**
   * A finished turn of the other side broke off: its words are kept for the next one. A next turn that ended while the check was out, and
   * had no check of its own (too short on its own), is judged now.
   */
  private holdPiece(turnIndex: number): void {
    const others = this.host.tail.turns().filter((x) => x.speaker === 'others');
    const turn = others.find((x) => x.index === turnIndex);
    if (!turn) return;
    this.pieces.hold(turnIndex, turn.text, turn.endedAt ?? this.deps.now());
    const next = others.find((x) => x.index > turnIndex);
    if (next && this.ended.has(next.index)) this.launchQuestionCall(next.index, false);
  }

  /** The early work brought no verdict and its turn has ended: it is judged as any finished turn. */
  private judgeAfterFailure(early: EarlyWork): void {
    this.early = null;
    this.launchQuestionCall(early.index, false);
  }

  /** The held question becomes the detected question: the bar is told, and asks for it through the same pipeline as the hotkey. */
  private publishEarly(early: EarlyWork): void {
    const w = early.written;
    if (this.early !== early || !w) return;
    // The setting and the destination are looked at again, as late as possible before the bar is told.
    if (!this.deps.autoAnswer?.() || !this.host.autoHolds()) return this.cancelEarly();
    this.early = null;
    this.pieces.drop(early.index);
    this.dropHeld();
    this.lastAuto = {
      words: normalisedWords(w.query),
      vector: w.vector,
      turn: { speaker: 'others', index: early.index },
    };
    this.held = { query: w.query, heard: w.heard, at: this.deps.now(), ...(w.answer ? { early: w.answer } : {}) };
    this.deps.onAutoQuestion?.();
  }

  /** The question call of an automatic answer is back. Only the call still current for this meeting counts; a skip, a repeat or a failure starts nothing. */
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
      if (!out.ok) {
        this.callAbort = null;
        return;
      }
      if (out.result.kind === 'open') {
        this.callAbort = null;
        this.holdPiece(judged.index);
        return;
      }
      this.pieces.drop(judged.index);
      if (out.result.kind !== 'question') {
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
      this.lastAuto = { words: normalisedWords(query), vector, turn: judged };
      this.held = { query, heard, at: this.deps.now() };
      this.deps.onAutoQuestion?.();
    } catch {
      if (this.callAbort === mine) this.callAbort = null;
      // a failed notification is a missed automatic answer, never a broken meeting
    }
  }
}
