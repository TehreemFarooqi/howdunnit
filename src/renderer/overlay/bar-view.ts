// What the bar shows, worked out from the page's store as plain values, so each rule can be tested without a window.

import type { MeetingNoticeCode, SourceName } from '../../shared/audio';
import { systemAudioName } from '../../shared/platform';
import { rendererPlatform } from '../common/host-platform';
import { barSettingsView, type BarSettings } from '../../shared/bar-settings';
import { DEFAULT_SETTINGS } from '../../shared/constants';
import { isMeetingRunning } from '../../shared/meeting-state';
import type { HeardTurn, MeetingStatus } from '../../shared/types';
import { OPACITY_MAX, opacityShown, roundOpacity } from '../common/meeting-bar';
import {
  autoLine,
  capturing,
  noticeSentence,
  sourceState,
  stateNotices,
  stateWord,
  type CaptureFailed,
  type SourceState,
  pausedLine,
} from './status';

/** What the page draws before its settings have arrived: the shipped defaults, in the narrow view the bar is given. */
export const BAR_DEFAULTS: BarSettings = barSettingsView(DEFAULT_SETTINGS);
/** The answer card is this much less see-through than the bar. */
const CARD_EXTRA = 0.1;

/** The alpha of the bar's background and of the answer card's. A stored value below the control's range is shown as its minimum. */
export function alphas(opacity: number): { bar: number; card: number } {
  const bar = opacityShown(opacity);
  return { bar, card: Math.min(OPACITY_MAX, roundOpacity(bar + CARD_EXTRA)) };
}

export interface BarInput {
  meeting: MeetingStatus;
  /** This bar has seen a starting or listening state: before that, an error or idle state is the meeting before's and is not shown. */
  ownMeetingSeen: boolean;
  /** Why a notice line is shown now (codes, the PC audio first): from main's report and from what this page could not open. */
  notices: readonly MeetingNoticeCode[];
  /** What this page could not open itself. */
  failed: CaptureFailed;
  turns: readonly HeardTurn[];
  /** Only the fields the bar reads: main gives this page no other setting (T31). */
  settings: BarSettings | null;
  /** The meter's step, 0 to 3. */
  level: number;
  /** Main switched automatic answers off for this meeting because the provider changed after the agreement. */
  autoPaused: boolean;
  expanded: boolean;
  /** An answer is being written: a second one must wait. */
  answering: boolean;
  /** A press or a choice on a source is being worked out; for the microphone that can be Windows' own question. */
  busy?: Readonly<Record<SourceName, boolean>>;
}

/** One of the two audio controls: its state, the words that say what pressing does (the accessible name and the tooltip), and its menu button. */
export interface SourceControlView {
  state: SourceState;
  name: string;
  title: string;
  disabled: boolean;
  /** Set while the control waits for the microphone to be given. */
  busy?: boolean;
  /** The icon is drawn crossed: the source is off or unavailable. */
  crossed: boolean;
  menuLabel: string;
  menuDisabled: boolean;
}

const MIC_NAMES: Record<SourceState, string> = {
  on: 'Switch microphone off',
  off: 'Switch microphone on',
  unavailable: 'Try the microphone again',
  starting: 'The microphone is not ready yet',
};

function sourceNames(platform: string): Record<SourceName, Record<SourceState, string>> {
  const audio = systemAudioName(platform);
  return {
    pc: {
      on: `Switch ${audio} off`,
      off: `Switch ${audio} on`,
      unavailable: `Try ${audio} again`,
      starting: `${audio} is not ready yet`,
    },
    mic: MIC_NAMES,
  };
}

export function sourceControl(
  m: MeetingStatus,
  failed: CaptureFailed,
  name: SourceName,
  /** A press on this control has not been answered yet. */
  pending = false,
): SourceControlView {
  const state = sourceState(m, failed, name);
  const platform = rendererPlatform();
  // A live microphone being switched off is not waiting for anything, so only one that is not yet on says so.
  const waiting = name === 'mic' && pending && (state === 'off' || state === 'unavailable');
  const text = waiting ? 'Waiting for the microphone' : sourceNames(platform)[name][state];
  const locked = state === 'starting';
  return {
    state,
    name: text,
    title: text,
    disabled: locked || waiting,
    ...(waiting ? { busy: true } : {}),
    crossed: state !== 'on' && state !== 'starting',
    menuLabel: name === 'pc' ? `${systemAudioName(platform)} device` : 'Choose microphone',
    menuDisabled: locked,
  };
}

export interface BarView {
  stateWord: string;
  listening: boolean;
  /** Main switched the sources off because nothing was heard: the line the bar says, with its button to go on. Null otherwise. */
  pausedLine: string | null;
  /** Audio is being captured now: the bar and the tile show the listening dot. */
  capturing: boolean;
  level: number;
  pc: SourceControlView;
  mic: SourceControlView;
  autoLine: string;
  /** The menu's automatic-answer switch: the setting, which takes effect at once whatever the meeting started with. */
  autoOn: boolean;
  answerEnabled: boolean;
  askEnabled: boolean;
  /** The turns row two shows: the latest one, or all that main sent when expanded. */
  shown: HeardTurn[];
  expandLabel: string;
  /** The notice lines, as sentences. */
  notices: string[];
  alpha: { bar: number; card: number };
}

/**
 * The project the bar asks and reveals sources for: the one the running meeting answers about (main answers every question of the bar
 * from it, whatever the active project is), and none when no meeting is starting or listening.
 */
export function meetingProjectId(meeting: MeetingStatus): string | null {
  return isMeetingRunning(meeting.state) ? (meeting.projectId ?? null) : null;
}

export function barView(i: BarInput): BarView {
  const listening = i.meeting.state === 'listening';
  const hasProject = meetingProjectId(i.meeting) !== null;
  // Off until the settings are read: automatic answers are never shown as on before the bar knows they are.
  const settingOn = i.settings?.meeting.autoAnswer === true;
  const latest = i.turns.length > 0 ? i.turns[i.turns.length - 1] : null;
  return {
    stateWord: stateWord(i.meeting, i.ownMeetingSeen, i.failed),
    listening,
    pausedLine: i.meeting.paused ? pausedLine(i.meeting.paused.minutes) : null,
    capturing: capturing(i.meeting, i.failed),
    level: listening ? Math.min(3, Math.max(0, Math.floor(i.level))) : 0,
    pc: sourceControl(i.meeting, i.failed, 'pc'),
    mic: sourceControl(i.meeting, i.failed, 'mic', i.busy?.mic),
    autoLine: autoLine(settingOn, i.autoPaused),
    autoOn: settingOn,
    // Nothing has been heard while connecting, so there is nothing to answer yet; a typed question waits for the meeting like it.
    answerEnabled: listening && hasProject && !i.answering,
    // Like Answer, only while listening: the typed field makes the window focusable, which must wait until the meeting is on.
    askEnabled: hasProject && listening,
    shown: i.expanded ? [...i.turns] : latest ? [latest] : [],
    expandLabel: i.expanded ? 'Show one line' : 'Show the last lines',
    notices: [...stateNotices(i.meeting), ...i.notices.map((code) => noticeSentence(code, i.failed))],
    alpha: alphas((i.settings ?? BAR_DEFAULTS).overlay.opacity),
  };
}

/** What the page watches to decide whether the collapsed bar must come back. */
export interface ExpandSignals {
  /** An answer is being written. */
  answering: boolean;
  /** The answer on the card ended in an error. */
  answerFailed: boolean;
  /** Main switched automatic answers off for this meeting. */
  autoPaused: boolean;
  /** The line the bar shows under itself about the microphone or the capture, or null. */
  notice: string | null;
  /** Counts every time a notice is set, so the same words set again are news again. */
  noticeSeq: number;
  /** How many times the Answer shortcut has been pressed on this page. */
  answerPressed: number;
}

/**
 * Whether the collapsed bar comes back by itself at this change: an answer starts (heard, automatic or typed), an answer ends in an error,
 * automatic answers become paused, the Answer shortcut is pressed, or a notice is set (again, with the same words too). Everything the user
 * must read arrives through one of these, and the tile shows none of it. A normal finished answer is not among them: the user collapsed
 * the bar on purpose, and the answer is still on the card when it comes back.
 */
export function shouldExpandBar(prev: ExpandSignals, next: ExpandSignals): boolean {
  const answerStarted = next.answering && !prev.answering;
  const answerFailed = next.answerFailed && !prev.answerFailed;
  const autoPaused = next.autoPaused && !prev.autoPaused;
  const shortcut = next.answerPressed !== prev.answerPressed;
  const notice = !!next.notice && next.noticeSeq !== prev.noticeSeq;
  return answerStarted || answerFailed || autoPaused || shortcut || notice;
}

/**
 * Which shape the page draws and what it knows about the window. `collapsed` is the shape drawn. `settled` is the shape main last
 * confirmed (the reply to a call came back ok), or null while the shape drawn is a different one: a call is out, or is about to be, and the
 * window may still be the other size. `confirmed` is that last confirmed shape. A change of shape that comes back to the confirmed
 * shape needs no call, so it is settled at once: two changes in one React batch leave the page where it began, the effect that sends
 * the call does not run, and with `settled` null for good the height would never be reported again.
 */
export interface CollapseState {
  collapsed: boolean;
  settled: boolean | null;
  confirmed: boolean;
}
export const initialCollapse: CollapseState = { collapsed: false, settled: false, confirmed: false };
export type CollapseAction =
  { type: 'set'; collapsed: boolean } | { type: 'toggle' } | { type: 'replied'; call: boolean; ok: boolean };

function draw(s: CollapseState, collapsed: boolean): CollapseState {
  return { collapsed, confirmed: s.confirmed, settled: collapsed === s.confirmed ? s.confirmed : null };
}

export function collapseReducer(s: CollapseState, a: CollapseAction): CollapseState {
  switch (a.type) {
    case 'set':
      return a.collapsed === s.collapsed ? s : draw(s, a.collapsed);
    case 'toggle':
      return draw(s, !s.collapsed);
    case 'replied':
      if (a.call !== s.collapsed) {
        // A reply for a shape the page has already left decides nothing about the shape drawn: the later call has its own reply.
        // A refusal changes nothing; a confirmation tells what the window now is.
        return a.ok ? { ...s, confirmed: a.call, settled: null } : s;
      }
      // Refused: back to the shape before the toggle, which is the one the window still has. No retry.
      return a.ok
        ? { collapsed: s.collapsed, settled: a.call, confirmed: a.call }
        : { collapsed: !a.call, settled: !a.call, confirmed: !a.call };
  }
}

/** The panel under the bar (the meeting menu or a device menu) after the bar is drawn as the tile or as the bar: the tile takes any open panel away, and it does not come back. */
export function panelAfterShape<P>(panel: P | null, collapsed: boolean): P | null {
  return collapsed ? null : panel;
}

/** The panel under the bar: the meeting menu, a device menu, or none. */
export type BarPanel = 'meeting' | SourceName | null;
export type PanelAction =
  | { type: 'toggle'; panel: 'meeting' | SourceName }
  | { type: 'close'; only?: 'meeting' | SourceName }
  | { type: 'lock'; mic: boolean; pc: boolean }
  | { type: 'shape'; collapsed: boolean };

/** One panel at a time. toggle: the same one closes, another replaces it. close: the one named, or any. lock: a device menu whose control is locked goes. shape: the tile takes any panel away. */
export function panelReducer(p: BarPanel, a: PanelAction): BarPanel {
  switch (a.type) {
    case 'toggle':
      return p === a.panel ? null : a.panel;
    case 'close':
      return a.only === undefined || p === a.only ? null : p;
    case 'lock':
      return (p === 'mic' && a.mic) || (p === 'pc' && a.pc) ? null : p;
    case 'shape':
      return panelAfterShape(p, a.collapsed);
  }
}

/** The bar's height is sent only while the bar is drawn and main has confirmed the window is the bar's size (not still the tile's). */
export function mayReportHeight(s: CollapseState): boolean {
  return !s.collapsed && s.settled === false;
}

/** The width the tile's window has (main's TILE_WIDTH, held equal by a test). A viewport no wider than this, with slack, is not the bar's. */
export const TILE_VIEWPORT = 132;
const VIEWPORT_SLACK = 8;

/** The window's width is wide enough to be the bar's: a measurement taken while it is still the tile's width must not be sent. */
export function viewportIsBar(width: number): boolean {
  return Number.isFinite(width) && width > TILE_VIEWPORT + VIEWPORT_SLACK;
}

const MAX_REPORTED_HEIGHT = 4000;

/**
 * The height to ask main for, or null when there is nothing to send: the measurement is not a usable number, or it rounds up
 * to the height already sent. Main accepts an integer from 1 to 4000 and clamps it to the screen.
 */
export function heightToReport(measured: number, last: number | null): number | null {
  if (!Number.isFinite(measured) || measured <= 0) return null;
  const h = Math.min(MAX_REPORTED_HEIGHT, Math.ceil(measured));
  return h === last ? null : h;
}

/** What a step of the resize observer does: the height to send (or null) and the height last sent, which a rejected measurement keeps. */
export function reportStep(measured: number, last: number | null): { send: number | null; last: number | null } {
  const send = heightToReport(measured, last);
  return { send, last: send ?? last };
}

/**
 * What one step of the resize observer does. Nothing is sent while `paused` (the tile is drawn, or main has not confirmed the bar's size), and not
 * from a window still tile-wide. `paused` must be the value of the render that changed the DOM: the observer fires after the tile is drawn but
 * before an effect's cleanup runs, and a measurement of the tile (44) taken then at the bar's width was once sent and remembered by main.
 */
export function measureStep(
  m: { paused: boolean; width: number; measured: number },
  last: number | null,
): { send: number | null; last: number | null } {
  if (m.paused || !viewportIsBar(m.width)) return { send: null, last };
  return reportStep(m.measured, last);
}

/** The space between the bar and the answer card: `.bar-root`'s `gap`, `--space-2`. A test holds the two together. */
export const BAR_CARD_GAP = 8;

const MIN_CARD_HEIGHT = 120;

/**
 * How tall the answer card may be: what is left under the bar, and the gap between the bar and the card, of the height main
 * allows the window (`cap`, 70% of the screen), never less than a readable strip. Undefined when the screen's height is not known.
 */
export function cardMaxHeight(cap: number, above: number, gap: number): number | undefined {
  if (!(cap > 0)) return undefined;
  return Math.max(MIN_CARD_HEIGHT, Math.floor(cap - above - gap));
}

/**
 * The open menu lies over the content under the bar, so the window must be tall enough to show all of it: the root's minimum
 * height is the part above the card, the gap, and the panel. Null (no minimum) when the panel is not measured or the content is
 * already at least that tall. `content` is the height the content has without any minimum.
 */
export function menuMinHeight(m: { above: number; gap: number; panel: number; content: number }): number | null {
  if (!Number.isFinite(m.above) || !Number.isFinite(m.panel) || !(m.panel > 0)) return null;
  const need = Math.ceil(m.above + m.gap + m.panel);
  return need > m.content ? need : null;
}

const KEPT_QUESTIONS = 8;

/** Remembers the question main took for a request, keeping only the latest few; a superseded ask's question ages out. */
export function rememberQuestion(
  known: Readonly<Record<number, string>>,
  requestId: number,
  question: string,
): Record<number, string> {
  const ids = Object.keys(known)
    .map(Number)
    .filter((id) => id !== requestId);
  const keep = ids.slice(Math.max(0, ids.length - (KEPT_QUESTIONS - 1)));
  const out: Record<number, string> = {};
  for (const id of keep) out[id] = known[id];
  out[requestId] = question;
  return out;
}

/** The heard question of the request on the card, if main has said it yet. */
export function questionFor(known: Readonly<Record<number, string>>, requestId: number | null): string | undefined {
  return requestId === null ? undefined : known[requestId];
}

/** The question on the answer card: the typed one, or else the heard one main announced for this request. Either order of arrival ends the same. */
export function cardQuestion(
  asked: string | null,
  known: Readonly<Record<number, string>>,
  requestId: number | null,
): string | undefined {
  return asked ?? questionFor(known, requestId);
}
