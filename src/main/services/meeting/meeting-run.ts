import type { EarlyAnswer } from './early-answer';
import type { AccountRun } from '../account/run-log';
import { MeetingContext } from '../../brain/meeting/context';
import { TranscriptTail } from '../../brain/meeting/transcript';
import { AnswerKey } from './meeting-answer-key';
import type { AudioSources } from './meeting-audio';
import type { MeetingAgreement } from './meeting-agreement';
import type { SilenceWatch } from './meeting-silence';
import { QuestionDetector, type DetectorDeps } from './meeting-questions';
import type { Problem } from '../ask/answer-runner';
import { attempt } from './meeting-steps';
import type { MeetingDeps } from './meeting-types';

export interface RunInit {
  /** The generation that names this meeting while it starts and listens (the status's meetingId). */
  id: number;
  /** The webContents id of the bar that started it: audio, the capture grant and the bar's controls are checked against it. */
  owner: number;
  note: MeetingAgreement;
  audio: AudioSources;
  /** The name of the speech provider, read once at the start: the failure sentences of this meeting name it even if a later lookup would fail. */
  speechName: string;
  /** The sentence for a speech service that cannot be reached, read once at the start. */
  openFailed: string;
  topicSearch?: MeetingDeps['topicSearch'];
  /** The topics changed without new speech: an update that waited for matching by meaning. */
  onTopicsMoved(): void;
  /** The causes the person has to act on changed. */
  onProblem?(): void;
  /** This meeting is the current one and listening. */
  listening(): boolean;
  account: AccountRun | null;
  counts: MeetingCounts;
  /** What the question detector and the check of the destination read from the service, and nothing else (see `runDeps`). */
  deps: RunDeps;
}

/** The members of the service's deps that a run and its parts call. */
export type RunDeps = DetectorDeps & Pick<MeetingDeps, 'answerDestination' | 'onAutoPaused'>;

/** Picks the members a run uses out of the service's deps, so the run holds those and not the whole set. */
export function runDeps(d: MeetingDeps, account: AccountRun | null, counts: MeetingCounts): RunDeps {
  const { questionCall, startEarlyAnswer } = d;
  return {
    // With an account run, the calls made for this meeting carry it.
    questionCall: account && questionCall ? (call, signal) => questionCall(call, signal, account) : questionCall,
    questionVector: d.questionVector,
    autoAnswer: d.autoAnswer,
    startEarlyAnswer:
      account && startEarlyAnswer
        ? (input) => countingDrops(startEarlyAnswer({ ...input, account }), counts)
        : startEarlyAnswer,
    onAutoQuestion: d.onAutoQuestion,
    now: d.now,
    windowChars: d.windowChars,
    answerDestination: d.answerDestination,
    onAutoPaused: d.onAutoPaused,
  };
}

/** What a meeting counts for the report of its account run. */
export interface MeetingCounts {
  turns: number;
  answersAuto: number;
  answersAsked: number;
  answersDropped: number;
}

export const noCounts = (): MeetingCounts => ({ turns: 0, answersAuto: 0, answersAsked: 0, answersDropped: 0 });

/** An early answer that is dropped before its turn is confirmed is counted, once. */
function countingDrops(early: EarlyAnswer | null, counts: MeetingCounts): EarlyAnswer | null {
  if (!early) return null;
  let settled = false;
  return {
    attach: (to) => {
      settled = true;
      return early.attach(to);
    },
    cancel: () => {
      if (!settled) counts.answersDropped += 1;
      settled = true;
      early.cancel();
    },
  };
}

/** Everything one meeting holds, from its start to its end. A start makes one; teardown drops it, so the next meeting starts with nothing. */
export class MeetingRun {
  readonly id: number;
  readonly owner: number;
  /** The account run of this meeting, made at its start; null without an account. */
  readonly account: AccountRun | null;
  readonly counts: MeetingCounts;
  /** The project this meeting's agreement named, for its whole life, whatever the settings say later. */
  readonly project: string;
  /** The speech provider's name, for this meeting's failure sentences. */
  readonly speechName: string;
  /** The sentence for a speech service that cannot be reached. */
  readonly openFailed: string;
  /** The answer destination the agreement named. */
  readonly agreedDestination: string;
  readonly tail = new TranscriptTail();
  /**
   * Microphone turns dropped as an echo of the speakers; later frames of the same turn are ignored. Keyed on the
   * session's turn number, which assumes the microphone session is not reopened mid-meeting (its numbers would restart).
   */
  readonly echoed = new Set<number>();
  /** Which feature notes the conversation is about. In memory, cleared when the meeting ends. */
  readonly topic: MeetingContext;
  hotkeyAt: number | null = null;
  /** The clock over the quiet of this meeting, made when it starts to listen. */
  silence: SilenceWatch | null = null;
  /** Stops the cache request of this meeting when it ends. */
  warmAbort: AbortController | null = null;
  /**
   * On once the meeting listens; off for good after a change of the answer destination. Whether automatic answers run is the setting,
   * read at each turn (a live switch); this only stops them for the rest of the meeting when the destination is no longer the agreed one.
   */
  destinationHeld = false;

  /** What stops automatic answers until the person acts, by cause, so each is said once. `answer`: an answer raised it, not only a check. */
  private readonly problems = new Map<string, { message: string; answer: boolean }>();

  /** The two speech streams and the bar's two switches. */
  readonly audio: AudioSources;
  /** The questions of the other side that automatic answers are made for. */
  readonly questions: QuestionDetector;
  /** The Answer key's question call. */
  readonly answerKey: AnswerKey;

  private readonly deps: RunDeps;
  private readonly listening: () => boolean;
  private readonly onProblem: (() => void) | undefined;

  constructor(init: RunInit) {
    this.id = init.id;
    this.owner = init.owner;
    this.account = init.account;
    this.counts = init.counts;
    this.project = init.note.projectId;
    this.speechName = init.speechName;
    this.openFailed = init.openFailed;
    this.audio = init.audio;
    this.agreedDestination = init.note.destination;
    this.deps = init.deps;
    this.listening = init.listening;
    this.onProblem = init.onProblem;
    this.topic = new MeetingContext(
      (text) => init.topicSearch?.(text, this.project) ?? [],
      // A topic update that waited for matching by meaning changed the shown titles. release() clears the context, so a late one never reaches a later meeting.
      () => init.onTopicsMoved(),
    );
    this.questions = new QuestionDetector(
      {
        project: this.project,
        tail: this.tail,
        listening: () => init.listening(),
        autoHolds: () => this.autoHolds(),
        problem: (p) => this.noteProblem(p, 'check'),
        works: () => this.clearProblems('check'),
      },
      init.deps,
    );
    this.answerKey = new AnswerKey(
      {
        project: this.project,
        tail: this.tail,
        questions: this.questions,
        listening: () => init.listening(),
        works: () => this.clearProblems('check'),
      },
      init.deps.questionCall,
    );
  }

  /** Keeps a cause the person has to act on, and tells the bar when it is new. */
  noteProblem(p: Problem, from: 'check' | 'answer'): void {
    if (!this.listening()) return;
    const known = this.problems.get(p.cause);
    if (known) {
      known.answer ||= from === 'answer';
      return;
    }
    this.problems.set(p.cause, { message: p.message, answer: from === 'answer' });
    this.onProblem?.();
  }

  /** An answer that got through shows that nothing stands in the way; a question check only that its own causes do not. */
  clearProblems(by: 'check' | 'answer'): void {
    let changed = false;
    for (const [cause, p] of this.problems) if (by === 'answer' || !p.answer) changed = this.problems.delete(cause);
    if (changed) this.onProblem?.();
  }

  answerNotices(): string[] {
    return [...this.problems.values()].map((p) => p.message);
  }

  /**
   * Auto-answer is allowed only while the answer destination is the one the agreement named. A change (provider, address or model)
   * ends it for the rest of the meeting, drops the pending question and tells the overlay once; manual Asks are unaffected.
   */
  autoHolds(): boolean {
    if (!this.destinationHeld) return false;
    if (this.deps.answerDestination() === this.agreedDestination) return true;
    this.destinationHeld = false;
    this.questions.dropHeld();
    this.questions.abortCall(); // what is already out for a turn is not wanted any more
    attempt('auto-paused', () => this.deps.onAutoPaused?.());
    return false;
  }

  /**
   * Drops what the meeting still has under way, in this order: the counts are logged and the topics cleared, then
   * the warm-up, the held question with its answer, the calls out and the Answer key's calls are stopped. It closes no stream: teardown
   * does that after the state has changed, so a stream that reports its own close finds the meeting already over.
   */
  release(): void {
    const { answers, total: gaps } = this.topic.gaps();
    // Numbers only: no topic id, title or word of speech.
    if (answers > 0) console.log(`[meeting] answers: ${answers}, gaps: ${gaps}`);
    this.topic.clear();
    this.silence?.stop();
    this.silence = null;
    this.warmAbort?.abort();
    this.warmAbort = null;
    this.questions.release();
    this.answerKey.release();
  }
}
