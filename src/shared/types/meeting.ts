// A meeting: what is heard, its state and its start and end.

import type { SourceName } from '../audio';

/** One turn event from the speech service, already normalised. `text` is everything heard so far in that turn. */
export interface SttTurn {
  kind: 'start' | 'update' | 'eager' | 'end' | 'resumed';
  turnIndex: number;
  text: string;
}

/** Who spoke: the user (microphone) or everyone else (PC audio). */
export type Speaker = 'you' | 'others';

/** One turn of speech as the overlay shows it. */
export interface HeardTurn {
  /** The speech service's turn number; unique only within one speaker. */
  index: number;
  speaker: Speaker;
  /** When the turn ended (clock of the meeting service), null while it is open. */
  endedAt: number | null;
  text: string;
  /** True once the speech service closed the turn; false while the person is still talking. */
  final: boolean;
}

export type MeetingState = 'idle' | 'starting' | 'listening' | 'error';

export interface MeetingStatus {
  state: MeetingState;
  /** Fixed wording written for the user; only with `error`. */
  message?: string;
  /** Only while starting or listening: whether the microphone is live in this meeting (the setting can differ mid-meeting). */
  microphone?: boolean;
  /** Only while starting or listening: the number that names this start. It lets the overlay tell whose reply and whose events it holds. */
  meetingId?: number;
  /** Only while starting or listening: the project this meeting answers about (the one its agreement named), whatever the active project is now. The bar asks and reveals sources with it. */
  projectId?: string;
  /** Only while starting or listening: whether automatic answers are on now (the setting: a live switch that takes effect at once). */
  autoAnswer?: boolean;
  /** Only while listening: the sentences for what stops automatic answers until the person acts (key, credit, limit, model, account). */
  answerNotices?: string[];
  /** Only while listening, and only true: the PC audio's speech stream was lost and is being opened again. Nothing of it is heard meanwhile. */
  reconnecting?: boolean;
  /** The microphone's speech stream was lost and is being opened again. */
  micReconnecting?: boolean;
  /**
   * Only while listening: nothing was heard for `minutes` and these sources were switched off for it. Switching a source on ends
   * the pause.
   */
  paused?: { sources: SourceName[]; minutes: number };
  /** Only while starting or listening: the PC's audio is switched on in this meeting (the bar's control; true until it is pressed). */
  pcOn?: boolean;
  /** Only while starting or listening: the PC's audio could not be captured, or its speech stream is not open. Pressing the control again tries once more. */
  pcUnavailable?: boolean;
  /** Only while starting or listening: the microphone is switched on (from the agreement at the start, then the bar's control). */
  micOn?: boolean;
  /** Only while starting or listening: the microphone is on, but could not be captured or its speech stream dropped or could not open. */
  micUnavailable?: boolean;
}

export interface MeetingDisclosure {
  /** The name of the project the words are for, as main holds it. */
  projectName: string;
  /** What goes where, written by main from the settings as they are now: each row names a destination (or "Kept") and what it gets. */
  map: { label: string; text: string }[];
  /** One sentence shown under the map. */
  note: string;
  /** 16 hex characters over the project, the three switches, the transcription provider and the answer destination (provider, address and model). */
  fingerprint: string;
  microphone: boolean;
  autoAnswer: boolean;
  /** Whether the bar will be left out of screen capture. */
  hideFromScreenShare: boolean;
  /** True when no key is stored for the transcription provider: the screen shows the key field, not the Start button. */
  needsKey: boolean;
  /** Main's own sentence when no answers provider is usable ("Add an API key for X first." or "Choose a model for X first."), or null. The screen shows it and no Start button; `meeting:agree` refuses with the same sentence. */
  blocked: string | null;
}

/** Sent to the main window at every end of a meeting. `message` is the reason to show; null for a plain end. */
export interface MeetingEnded {
  message: string | null;
}

/** Where the overlay gets its audio. `synthetic` and `silent` exist only in end-to-end test runs. */
export type CaptureSource = 'loopback' | 'synthetic' | 'silent';

export interface MeetingStartResult {
  source: CaptureSource;
  /** Whether this meeting listens to the microphone: the value the consent dialog described. */
  microphone: boolean;
  /** The same number the state events carry for this meeting. */
  meetingId: number;
}

export interface MeetingTranscript {
  turns: HeardTurn[];
  /** Titles of the notes the conversation is about (titles only, never text). */
  topic?: string[];
  /** Fixed wording for the user, e.g. the microphone dropped out. Shown as it is, never compared. */
  notice?: string;
  /** Why the notice is there; the page decides by this and not by the sentence. */
  noticeCode?: 'pc-unavailable' | 'mic-unavailable';
  /** Every reason there is a notice now, the PC audio first. `notice` and `noticeCode` are the first of them. Absent when there is none. */
  noticeCodes?: Array<'pc-unavailable' | 'mic-unavailable'>;
}
