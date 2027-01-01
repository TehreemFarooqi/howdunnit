import { rendererPlatform } from '../common/host-platform';
import {
  MIC_UNAVAILABLE_NOTICE,
  PC_UNAVAILABLE_NOTICE,
  type MeetingNoticeCode,
  type SourceName,
} from '../../shared/audio';
import type { MeetingStatus } from '../../shared/types';

/**
 * Whether this bar has seen a state of its own meeting: starting or listening, once, for as long as the page lives. The state
 * main holds when a new bar opens may be an `error` or `idle` left by the meeting before, and it must not be taken for this one's.
 */
export function sawOwnMeeting(seen: boolean, m: MeetingStatus): boolean {
  return seen || m.state === 'starting' || m.state === 'listening';
}

/**
 * The state in words. A page that has not seen its own meeting yet is still connecting, whatever state it was handed; after
 * that an error is the last thing a bar shows before main closes it. A meeting that listens with nothing captured (every source
 * off or unavailable) is Paused, so the bar never says Listening while no audio is taken.
 */
export function stateWord(m: MeetingStatus, ownMeetingSeen: boolean, failed: CaptureFailed): string {
  if (!ownMeetingSeen) return 'Connecting…';
  switch (m.state) {
    case 'listening':
      if (m.reconnecting === true || (m.micReconnecting === true && !capturing(m, failed))) return 'Reconnecting…';
      return capturing(m, failed) ? 'Listening' : 'Paused';
    case 'error':
      return 'Listening stopped';
    default:
      return 'Connecting…';
  }
}

/** What the page itself could not open: it tells main to switch the source off, and shows it as unavailable from this. */
export interface CaptureFailed {
  pc: boolean;
  mic: boolean;
}

/** What a source's control is doing. Decided from the status flags and what the page could not open, never from a sentence. */
export type SourceState = 'on' | 'off' | 'unavailable' | 'starting';

/** Whether any audio is being heard now: the meeting listens and at least one source is on and has its stream. Drives the listening dot and the state word. */
export function capturing(m: MeetingStatus, failed: CaptureFailed): boolean {
  const pc = m.reconnecting !== true && sourceState(m, failed, 'pc') === 'on';
  return pc || (m.micReconnecting !== true && sourceState(m, failed, 'mic') === 'on');
}

export function sourceState(m: MeetingStatus, failed: CaptureFailed, name: SourceName): SourceState {
  if (m.state !== 'listening') return 'starting';
  if (name === 'pc') {
    if (failed.pc || m.pcUnavailable === true) return 'unavailable';
    return m.pcOn === false ? 'off' : 'on';
  }
  if (failed.mic || m.micUnavailable === true) return 'unavailable';
  return m.micOn === false ? 'off' : 'on';
}

/** The reasons for a notice line now: what main reports (by code) and what the page could not open itself. The PC audio comes first. */
export function noticeCodesShown(fromMain: readonly MeetingNoticeCode[], failed: CaptureFailed): MeetingNoticeCode[] {
  const out: MeetingNoticeCode[] = [];
  if (failed.pc || fromMain.includes('pc-unavailable')) out.push('pc-unavailable');
  if (failed.mic || fromMain.includes('mic-unavailable')) out.push('mic-unavailable');
  return out;
}

/**
 * The line for a notice code. macOS never asks for a refused permission again, so there the line also says where it is turned on, but
 * only for a source this page could not open: main reports the same codes when the speech service's connection fails.
 */
export function noticeSentence(code: MeetingNoticeCode, failed: CaptureFailed): string {
  const mac = rendererPlatform() === 'darwin';
  if (code !== 'pc-unavailable')
    return mac && failed.mic
      ? `${MIC_UNAVAILABLE_NOTICE} Check System Settings, Privacy & Security, Microphone.`
      : MIC_UNAVAILABLE_NOTICE;
  if (!mac) return PC_UNAVAILABLE_NOTICE;
  const line = 'Mac audio could not be captured. Typed questions still work.';
  return failed.pc ? `${line} Check System Settings, Privacy & Security, Screen & System Audio Recording.` : line;
}

/** The notice lines that come from main's state itself, as sentences. */
export function stateNotices(m: MeetingStatus): string[] {
  const out = m.answerNotices ?? [];
  if (m.reconnecting !== true && m.micReconnecting !== true) return out;
  // Each source has its own stream: while the other is open, only this one goes unheard.
  const pc = m.reconnecting !== true && m.pcOn !== false && m.pcUnavailable !== true;
  const mic = m.micReconnecting !== true && m.micOn === true && m.micUnavailable !== true;
  return [pc ? RECONNECTING_MIC_NOT_HEARD : mic ? RECONNECTING_PC_NOT_HEARD : RECONNECTING_NOTHING_HEARD, ...out];
}

export const RECONNECTING_NOTHING_HEARD = 'Reconnecting to the speech service. Nothing is being heard.';
const RECONNECTING_PC_NOT_HEARD = 'Reconnecting to the speech service. The other side is not being heard.';
const RECONNECTING_MIC_NOT_HEARD = 'Reconnecting to the speech service. Your microphone is not being heard.';

/** The bar's line while main has paused the meeting because nothing was heard, for the minutes main waited. */
export const pausedLine = (minutes: number): string => `Listening is paused: nothing was heard for ${minutes} minutes.`;

export const AUTO_PAUSED_LINE = 'Auto answer paused: the AI provider changed. Press Answer.';

/**
 * The small line under the bar. Automatic answers follow the setting, a live switch; a pause (the provider changed after the agreement)
 * is shown only while the setting is on.
 */
export function autoLine(settingOn: boolean, paused: boolean): string {
  if (!settingOn) return 'Auto answer off';
  return paused ? AUTO_PAUSED_LINE : 'Auto answer on';
}
