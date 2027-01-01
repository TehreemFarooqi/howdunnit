import { create } from 'zustand';
import type { MeetingNoticeCode, SourceName } from '../../shared/audio';
import type { BarSettings } from '../../shared/bar-settings';
import type { HeardTurn, MeetingStatus } from '../../shared/types';
import { rememberQuestion } from './bar-view';
import {
  noticeCodesShown,
  noticeSentence,
  pausedLine,
  sawOwnMeeting,
  stateNotices,
  type CaptureFailed,
} from './status';

interface OverlayState {
  /** Only the fields the bar reads: main gives this page no other setting (T31). */
  settings: BarSettings | null;
  meeting: MeetingStatus;
  /** This page has been told a starting or listening state: the first state it is handed may be the last meeting's error. */
  ownMeetingSeen: boolean;
  turns: HeardTurn[];
  /** What main says is unavailable (its codes, from the last transcript it sent): gone as soon as main stops saying it. */
  mainNotices: MeetingNoticeCode[];
  /** What this page could not open itself. Cleared when the source is opened again and when the meeting ends. */
  failed: CaptureFailed;
  /** The lines shown under the bar, by code (PC audio first): worked out from the two above, never stored on their own. */
  notices: MeetingNoticeCode[];
  /** Counts every time the lines change to something that has words, so the collapsed bar comes back for each (bar-view.ts). */
  noticeSeq: number;
  /** The sentences from main's state that have been news already: each brings a collapsed bar back once. */
  told: readonly string[];
  /** The id of the microphone this page has open, or null. For the menu's ticked line. */
  micDeviceId: string | null;
  /** A press or a choice on that source is being worked out: its menu offers no choice meanwhile. */
  busy: Record<SourceName, boolean>;
  /** The level meter's step, 0 to 3, from the frames this page sends. A number only: no sample is kept. */
  level: number;
  /** When this page first saw the meeting listening (milliseconds since the epoch), or null. */
  listeningSince: number | null;
  /** Main switched automatic answers off for this meeting because the AI provider changed after the agreement. */
  autoPaused: boolean;
  /** The question main took for a heard ask, by request id. Only the latest few; dropped with the page. */
  heardQuestions: Record<number, string>;
  /** Main refused the last setting the bar's menu wrote: the sentence for it. Cleared when the next write starts and when the menu closes. */
  saveError: string | null;
  setSettings(s: BarSettings): void;
  setSaveError(message: string | null): void;
  setMeeting(m: MeetingStatus, now?: number): void;
  setTurns(t: HeardTurn[]): void;
  setMainNotices(codes: readonly MeetingNoticeCode[]): void;
  setFailed(source: SourceName, failed: boolean): void;
  setMicDeviceId(id: string | null): void;
  setBusy(source: SourceName, busy: boolean): void;
  /** Everything about notices and failures goes: a meeting ended. */
  resetNotices(): void;
  setLevel(step: number): void;
  setAutoPaused(paused: boolean): void;
  addHeardQuestion(requestId: number, question: string): void;
  clearHeardQuestions(): void;
}

/** The change of the two sources of a notice, with the lines worked out again. The counter moves only when the lines change and say something. */
function withNotices(
  s: OverlayState,
  change: Partial<Pick<OverlayState, 'mainNotices' | 'failed' | 'micDeviceId' | 'told'>>,
): Partial<OverlayState> {
  const mainNotices = change.mainNotices ?? s.mainNotices;
  const failed = change.failed ?? s.failed;
  const notices = noticeCodesShown(mainNotices, failed);
  const words = (codes: readonly MeetingNoticeCode[], cannotOpen: CaptureFailed): string =>
    codes.map((code) => noticeSentence(code, cannotOpen)).join(' ');
  const changed = words(notices, failed) !== words(s.notices, s.failed);
  return { ...change, notices, noticeSeq: changed && notices.length > 0 ? s.noticeSeq + 1 : s.noticeSeq };
}

export const useOverlayStore = create<OverlayState>((set) => ({
  settings: null,
  meeting: { state: 'idle' },
  ownMeetingSeen: false,
  turns: [],
  mainNotices: [],
  failed: { pc: false, mic: false },
  notices: [],
  noticeSeq: 0,
  told: [],
  micDeviceId: null,
  busy: { pc: false, mic: false },
  level: 0,
  listeningSince: null,
  autoPaused: false,
  heardQuestions: {},
  saveError: null,
  setSettings: (settings) => set({ settings }),
  setSaveError: (saveError) => set({ saveError }),
  // The meeting is counted from the first moment this page sees it listening, and again from nothing if it stops listening.
  setMeeting: (meeting, now = Date.now()) =>
    set((s) => {
      // A sentence from main's state is news as a new notice code is, so a collapsed bar comes back for it (bar-view.ts), once.
      // Each pause is news of its own: its line is forgotten once the pause is over.
      const over = !meeting.paused && s.meeting.paused ? pausedLine(s.meeting.paused.minutes) : null;
      const told = over ? s.told.filter((n) => n !== over) : s.told;
      const lines = [...stateNotices(meeting), ...(meeting.paused ? [pausedLine(meeting.paused.minutes)] : [])];
      const news = lines.filter((n) => !told.includes(n));
      return {
        told: news.length > 0 ? [...told, ...news] : told,
        ...(news.length > 0 ? { noticeSeq: s.noticeSeq + 1 } : {}),
        meeting,
        ownMeetingSeen: sawOwnMeeting(s.ownMeetingSeen, meeting),
        listeningSince: meeting.state === 'listening' ? (s.listeningSince ?? now) : null,
      };
    }),
  setTurns: (turns) => set({ turns }),
  setMainNotices: (codes) => set((s) => withNotices(s, { mainNotices: [...codes] })),
  setFailed: (source, failed) =>
    set((s) => (s.failed[source] === failed ? s : withNotices(s, { failed: { ...s.failed, [source]: failed } }))),
  setMicDeviceId: (micDeviceId) => set({ micDeviceId }),
  setBusy: (source, busy) => set((s) => (s.busy[source] === busy ? s : { busy: { ...s.busy, [source]: busy } })),
  resetNotices: () =>
    set((s) =>
      withNotices(
        { ...s, noticeSeq: s.noticeSeq },
        { mainNotices: [], failed: { pc: false, mic: false }, micDeviceId: null, told: [] },
      ),
    ),
  setLevel: (level) => set((s) => (s.level === level ? s : { level })),
  setAutoPaused: (autoPaused) => set({ autoPaused }),
  addHeardQuestion: (requestId, question) =>
    set((s) => ({ heardQuestions: rememberQuestion(s.heardQuestions, requestId, question) })),
  clearHeardQuestions: () => set((s) => (Object.keys(s.heardQuestions).length === 0 ? s : { heardQuestions: {} })),
}));
