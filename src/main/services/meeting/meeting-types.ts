import type { AccountRun } from '../account/run-log';
import type { TopicHit } from '../../brain/meeting/context';
import type { Coverage } from '../../brain/retrieve/select';
import type { CaptureSource, MeetingStatus, MeetingTranscript, Speaker } from '../../../shared/types';
import type { Problem } from '../ask/answer-runner';
import type { MeetingAgreement } from './meeting-agreement';
import type { EarlyAnswer } from './early-answer';
import type { SilenceLimits } from './meeting-silence';
import type { QuestionCallOutcome } from './question-call';
import type { SttProvider } from '../stt/provider';

// What the meeting service exposes and needs: its dependencies, the shapes it hands out and the limits it keeps. No behaviour.

export const RECENT_TURNS_SHOWN = 6;
/** A hotkey press older than this is not the start of the Ask that follows. */
export const HOTKEY_WINDOW_MS = 3_000;
/** A detected question older than this is no longer worth answering. */
export const AUTO_QUESTION_TTL_MS = 30_000;
/** Minimum cosine similarity between two auto-detected questions within AUTO_DEDUP_WINDOW_MS to treat the second as a repeat. */
export const AUTO_DEDUP_MIN_COS = 0.95;
/** Window (ms) in which an identical or semantically duplicate auto-detected question is silently skipped. */
export const AUTO_DEDUP_WINDOW_MS = 120_000;
/** When the rules are unsure about a turn of the other side, it is looked at by the question call only when it has at least this many words. */
export const QUESTION_CALL_MIN_WORDS = 3;
/** A turn that broke off is joined to the next turn of the other side when that is first heard at most this long after it ended. */
export const OPEN_PIECE_MS = 10_000;
/** The Answer key waits this long for the question to be written out, then uses the turn as it was heard. */
export const ANSWER_KEY_CALL_MS = 1_500;
/** What a meeting question is refused with when no speech has been heard. */
export const MSG_NOTHING_HEARD = 'Nothing has been heard yet.';
/** What writeOutAsk gives when a later press of the Answer key took its place: that press answers, this one must stop. */
export const ASK_REPLACED: unique symbol = Symbol('ask-replaced');

/** How a meeting ended, as teardown reports it. A `message` is the reason the user is shown; none means a plain end (the user pressed End, the bar went away). */
export interface MeetingEnd {
  message: string | null;
}

/**
 * A hook may be absent only where absence means the feature is off (no question call, no early answer, no topic search, no warm-up). The destination
 * check and the two ends are required, because their absence would let automatic answers or a running answer go on.
 */
export interface MeetingDeps {
  /** webContents id of the overlay window, null when it is gone. */
  overlayId(): number | null;
  /** The speech provider for a start. `meetingId` is the number of the meeting's account run, when it has one. */
  sttProvider(meetingId?: string): SttProvider;
  /** The account run of a meeting about this project, made when it starts; null in the GitHub build. */
  startRun?(projectId: string): AccountRun | null;
  /** The speech provider's name for sentences. */
  sttName(): string;
  /** The sentence for a speech service that cannot be reached. Absent: `openFailedMessage(sttName())`. The account path names no key. */
  openFailedMessage?(): string;
  /** True when the speech provider needs no key or its key is set. */
  hasKey(): boolean;
  /**
   * The note the main window's agreement left (take it once; it is gone afterwards). Null when there is none or it is stale.
   * The microphone, the automatic-answer agreement and its destination come from the note and from nothing else.
   */
  takeAgreement(): MeetingAgreement | null;
  /** The active project now. A meeting starts only while it is the note's project; from then on the meeting keeps that project and never reads this again. */
  activeProject(): string | null;
  captureSource(): CaptureSource;
  windowChars(): number;
  /** An answer is being written: a paused meeting does not end under it. Absent means none ever is. */
  answering?(): boolean;
  /** Shorter times for the pause after silence. Set only by the end-to-end test build; absent means the app's own. */
  silenceLimits?: SilenceLimits;
  emitState(s: MeetingStatus): void;
  emitTranscript(t: MeetingTranscript): void;
  /**
   * The meeting has reached `listening`: called once, before the bar is made passive and before the state is reported. The main window
   * hides here. A throw is ignored: a main window that stays on screen must not end a meeting.
   */
  onListening?(): void;
  /** The overlay is passive (not focusable) while listening. */
  setPassive(on: boolean): void;
  /** A meeting is starting or listening: the overlay stays protected from capture and cannot be hidden until it ends. */
  setMeetingActive(on: boolean): void;
  now(): number;
  recordLatency(ms: number, trigger: 'manual' | 'auto'): void;
  /** The meeting is over, for any reason: stop any answer still running for a meeting question. */
  onEnded(): void;
  /**
   * The meeting is over, for any reason or as a failed start (teardown calls it once, after everything is released). The reason, when
   * there is one, is in `message`: the caller shows it and closes the bar either way.
   */
  onEnd(end: MeetingEnd): void;
  /** The "Auto-answer" setting, read at each finished turn. Absent means off. */
  autoAnswer?(): boolean;
  /**
   * The question call: one small model call that says whether the new turn asks something and writes the question out in full ('turn'),
   * or writes out what was just asked for the Answer key ('answer-key'). It never judges whether the project could answer it. It sends the turns to the answering provider, so the service calls it only where the agreement says so
   * (automatic answers on, the destination held) or the Answer key was pressed. Absent means no such call. It must never reject.
   */
  questionCall?(
    call: QuestionCallRequest,
    signal: AbortSignal,
    account?: AccountRun | null,
  ): Promise<QuestionCallOutcome>;
  /**
   * The vector of a question the question call wrote, made on this computer, for telling that it repeats one just asked; null when
   * there is none. Absent means only the same words are a repeat.
   */
  questionVector?(query: string, signal: AbortSignal): Promise<Float32Array | null>;
  /**
   * Starts the lookup and the answer for a question the question call wrote at the speech service's early end-of-turn signal, holding
   * everything the answer says until the turn is known to be over. Null when it cannot be started now (another answer is being written):
   * the answer then starts when the turn ends, as for any automatic answer. It sends to the answers provider, so the service calls it only
   * where the agreement says so, and cancels what it returns when the speaker carries on or the turn ends with other words.
   */
  startEarlyAnswer?(input: {
    projectId: string;
    query: string;
    heard: string[];
    account?: AccountRun;
  }): EarlyAnswer | null;
  /** A detected question is waiting: tell the overlay, which then asks for it with takeAutoInput() through the same pipeline as the hotkey. */
  onAutoQuestion?(): void;
  /** Where an answer would go right now: the answers provider's id, base URL and model. Auto-answer holds only while it equals what the agreement named. */
  answerDestination(): string;
  /** Auto-answer was switched off for the rest of the meeting because the answer destination changed. Carries no text. */
  onAutoPaused?(): void;
  /** The best matching feature notes for the latest final turns, in main and without a model. Absent means no topic. */
  topicSearch?(text: string, projectId: string): TopicHit[] | Promise<TopicHit[]>;
  /**
   * The meeting is now listening and the destination is still the one the agreement named: load the answering provider's prompt cache with the
   * part of an answer that does not change (the answer rules and the project's system page; nothing heard). Called once per meeting; the signal
   * is aborted when the meeting ends. It must never reject; a failure changes nothing.
   */
  warmCache?(projectId: string, signal: AbortSignal, account?: AccountRun): Promise<void> | void;
  /** The meeting is now listening (consent given): start loading the local model and building the vectors of the notes. Never waits. */
  warmTopics?(projectId: string): void;
}

/**
 * What the service asks the question call. For automatic answers: what the new turn does, given the turns before it and which of them
 * were answered. For the Answer key: the question written out over the turns heard, with the questions already answered.
 */
export type QuestionCallRequest =
  | {
      kind: 'turn';
      projectId: string;
      before: Array<{ speaker: Speaker; text: string; answered: boolean }>;
      turn: string;
    }
  | {
      kind: 'answer-key';
      projectId: string;
      turns: Array<{ speaker: Speaker; text: string }>;
      answered: string[];
    };

/** What the service learns about a finished meeting answer. Ids, a verdict and the answer's own text; none of it is stored or logged. */
export interface AnswerReport {
  /** The lookup's verdict; `no-notes` or null when the notes were not used. */
  coverage: Coverage | 'no-notes' | null;
  topicIds: string[];
  text: string;
  /** The answer was NOT_FOUND. */
  notFound: boolean;
}

/** What beginAsk hands out: the latency clock, and the way to count the answer for the meeting that began the ask. */
export interface AskHandle {
  firstToken(): void;
  /** Counts a finished answer. Ignored when that meeting has ended or another has begun since. */
  noteAnswer(a: AnswerReport): void;
  /** An automatic answer failed for a cause the person has to act on: the bar says it, once. Ignored as `noteAnswer` is. */
  failed?(problem: Problem): void;
}

export type StartResult =
  { ok: true; source: CaptureSource; microphone: boolean; meetingId: number } | { ok: false; message: string };
