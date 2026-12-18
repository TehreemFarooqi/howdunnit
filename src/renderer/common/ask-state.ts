import type { AnswerDone, AnswerErrorReason, AskOutcome, Reference } from '../../shared/types';
import { cleanIpcError } from './format';

export type AskStatus = 'idle' | 'working' | 'done' | 'error';

export interface AskState {
  status: AskStatus;
  /** The streamed text while working; the final text once done. Empty for NOT_FOUND. */
  text: string;
  references: Reference[];
  /** The question as the model understood it, when the project does not contain the answer. */
  notFound: string | null;
  /** The answer is real text that the provider stopped before it was finished. Set only once the answer is done. */
  cutShort: boolean;
  error: string | null;
  /** Estimated USD of the call, null when unknown. */
  cost: number | null;
  /** The project the question was asked of: its references resolve against this one, not the project selected later. */
  projectId: string | null;
  /** An automatic answer: until it has real text it is pending and the card shows what was there before it (see `visibleState`). */
  auto: boolean;
  /** The id main gave this answer so it can be rated (Store build with the account only); null otherwise. Set only once the answer is done. */
  feedbackId: string | null;
  /** What the card showed when an automatic answer started; given back when that answer ends without ever showing text. Null for a manual answer, once text shows, or when the card was empty. */
  behind: AskState | null;
}

export const initialAsk: AskState = {
  status: 'idle',
  text: '',
  references: [],
  notFound: null,
  cutShort: false,
  error: null,
  cost: null,
  projectId: null,
  auto: false,
  feedbackId: null,
  behind: null,
};

export type AskAction =
  | { type: 'start'; projectId?: string | null; auto?: boolean }
  /** The pending automatic answer ended without showing anything: the card goes back to what it showed before. */
  | { type: 'restore' }
  | { type: 'delta'; text: string }
  | { type: 'reference'; reference: Reference }
  | { type: 'done'; done: AnswerDone }
  | { type: 'error'; message: string; reason?: AnswerErrorReason }
  | { type: 'cancel' }
  | { type: 'dismiss' };

/**
 * Events only count while an answer is in flight, so a late event of a cancelled answer changes nothing.
 * Streamed references are provisional: `done` carries the authoritative list and replaces them.
 */
export function askReducer(s: AskState, a: AskAction): AskState {
  switch (a.type) {
    case 'start': {
      // A manual answer takes the card at once. An automatic one starts pending: the card keeps showing what it showed (a pending one in
      // front of it is replaced, and what was behind that stays behind).
      const behind = a.auto
        ? hiddenPending(s)
          ? s.behind
          : s.status === 'idle'
            ? null
            : { ...s, behind: null }
        : null;
      return { ...initialAsk, status: 'working', projectId: a.projectId ?? null, auto: a.auto === true, behind };
    }
    case 'restore':
      return s.behind ?? initialAsk;
    case 'cancel':
      return s.status === 'working' ? (hiddenPending(s) ? (s.behind ?? initialAsk) : initialAsk) : s;
    case 'dismiss':
      // The card was closed: whatever it showed, working, done or failed, is gone. Events of that request that arrive later are dropped as for a cancel.
      return initialAsk;
    case 'delta': {
      if (s.status !== 'working') return s;
      const next = { ...s, text: s.text + a.text };
      return holdBack(next.text) ? next : { ...next, behind: null }; // real text: the answer takes the card
    }
    case 'reference':
      return s.status === 'working' && !s.references.some((r) => r.blockId === a.reference.blockId)
        ? { ...s, references: [...s.references, a.reference] }
        : s;
    case 'done':
      return s.status === 'working'
        ? {
            status: 'done',
            text: a.done.notFound === null ? a.done.text : '',
            references: a.done.references,
            notFound: a.done.notFound,
            cutShort: a.done.cutShort,
            error: null,
            cost: a.done.usage?.estimatedCost ?? null,
            projectId: s.projectId,
            auto: s.auto,
            feedbackId: a.done.feedbackId ?? null,
            behind: null,
          }
        : s;
    case 'error':
      // What streamed stays on screen beside the error, except for a refusal: the provider declined, so none of that text is an answer.
      return s.status === 'working'
        ? { ...s, status: 'error', error: a.message, ...(a.reason === 'refused' ? { text: '', references: [] } : {}) }
        : s;
  }
}

/** Who started the answer on screen. An automatic one is a question the meeting service detected; a manual one is a hotkey press or a typed question. */
/** The id of the request whose events are on screen: none while nothing is shown. Pages look a request's question up with it. */
export function shownRequestId(status: AskStatus, requestId: number | null): number | null {
  return status === 'idle' ? null : requestId;
}

export type AskOrigin = 'auto' | 'manual';

/**
 * An automatic answer that is working and has no real text yet (nothing, or a start that may still turn out to be NOT_FOUND): the only
 * answer a newer detected question or a manual Ask may replace. It is invisible: the card shows what it showed before.
 */
const pendingAuto = (s: AskState, origin: AskOrigin | null): boolean =>
  s.status === 'working' && holdBack(s.text) && origin === 'auto';

/** The same, read from the state itself. */
export function hiddenPending(s: AskState): boolean {
  return s.status === 'working' && s.auto && holdBack(s.text);
}

/** What the card shows: while an automatic answer is pending, what was there before it (or nothing); otherwise the state itself. */
export function visibleState(s: AskState): AskState {
  return hiddenPending(s) ? (s.behind ?? initialAsk) : s;
}

/**
 * What a detected question does to the answer on screen. At most one automatic answer is in flight: a newer question
 * replaces it only while it has not started streaming. A streaming answer, or a manual Ask still working, is never
 * replaced. A finished answer is final (it is not re-answered); the next question gets a fresh answer.
 */
export function autoAnswerAction(s: AskState, origin: AskOrigin | null): 'start' | 'ignore' {
  return s.status !== 'working' || pendingAuto(s, origin) ? 'start' : 'ignore';
}

/** A detected question is started after the current answer ends only if it is younger than this. */
export const AUTO_DEFER_MS = 30_000;

/** The one slot for a question detected while an answer was showing. Memory only, holds no text: main keeps the question itself. */
export class AutoDeferral {
  private held: { at: number; projectId: string; allowed: () => boolean } | null = null;

  /** The latest one replaces any earlier one and restarts the clock. */
  hold(at: number, projectId: string, allowed: () => boolean = () => true): void {
    this.held = { at, projectId, allowed };
  }

  /** Once only: the project to answer for, or null when nothing is held, it has expired or it is no longer allowed. */
  take(now: number): string | null {
    const h = this.held;
    this.held = null;
    return h && now - h.at < AUTO_DEFER_MS && h.allowed() ? h.projectId : null;
  }

  clear(): void {
    this.held = null;
  }
}

/** The typed box and the "answer what was said" button wait for a working answer, except a pending automatic one, which a manual Ask cancels. */
export function manualBlocked(s: AskState, origin: AskOrigin | null): boolean {
  return s.status === 'working' && !pendingAuto(s, origin);
}

/** True while a stream could still turn out to be `NOT_FOUND: ...`, so the window waits instead of flashing it as an answer. */
export function holdBack(text: string): boolean {
  const t = text.trimStart();
  return t === '' || 'NOT_FOUND'.startsWith(t) || t.startsWith('NOT_FOUND');
}

const MAX_REQUEST_ID = 2147483647;
let lastRequestId = 0;

/**
 * The window picks its own request ids. The counter starts from the clock so a reloaded page cannot reuse the
 * id of a request that main still holds, and stays inside the positive 31-bit range main accepts.
 */
export function nextRequestId(now: number = Date.now()): number {
  if (lastRequestId === 0) lastRequestId = (now % 1_000_000_000) + 1;
  else lastRequestId += 1;
  if (lastRequestId > MAX_REQUEST_ID) lastRequestId = 1;
  return lastRequestId;
}

type AnswerEventMap = {
  delta: { requestId: number; text: string };
  reference: { requestId: number; reference: Reference };
  done: { requestId: number; done: AnswerDone };
  error: { requestId: number; message: string; reason?: AnswerErrorReason };
};

/** Turns a main-process answer event into an action, or null when it belongs to a request that is no longer current. */
export function routeAnswerEvent<K extends keyof AnswerEventMap>(
  currentId: number | null,
  kind: K,
  evt: AnswerEventMap[K],
): AskAction | null {
  if (currentId === null || evt.requestId !== currentId) return null;
  switch (kind) {
    case 'delta':
      return { type: 'delta', text: (evt as AnswerEventMap['delta']).text };
    case 'reference':
      return { type: 'reference', reference: (evt as AnswerEventMap['reference']).reference };
    case 'done':
      return { type: 'done', done: (evt as AnswerEventMap['done']).done };
    default: {
      const e = evt as AnswerEventMap['error'];
      return { type: 'error', message: cleanIpcError(e.message), ...(e.reason ? { reason: e.reason } : {}) };
    }
  }
}

/**
 * What to do when the `ask:start` call settles. Its reply carries how the answer ended, and the events carry the same
 * end, so either may come first: the reducer ignores whichever is second. A superseded request, or one settling after
 * a cancel or a newer ask, changes nothing.
 */
export function settleStart(
  currentId: number | null,
  requestId: number,
  outcome: { ok: true; result: AskOutcome } | { ok: false; error: unknown },
): AskAction | null {
  if (currentId !== requestId) return null;
  if (!outcome.ok) return { type: 'error', message: cleanIpcError(outcome.error) };
  switch (outcome.result.kind) {
    case 'done':
      return { type: 'done', done: outcome.result.done };
    case 'error':
      return {
        type: 'error',
        message: cleanIpcError(outcome.result.message),
        ...(outcome.result.reason ? { reason: outcome.result.reason } : {}),
      };
    default:
      return null;
  }
}

/**
 * Times one request from sending to the first of its `done` event or its settled call. `finish` answers once per request:
 * a later finish, a finish for another request, or a finish after `cancel` gives null. The result is never negative.
 */
export class AskTimer {
  private id: number | null = null;
  private startedAt = 0;

  begin(requestId: number, now: number): void {
    this.id = requestId;
    this.startedAt = now;
  }

  finish(requestId: number, now: number): number | null {
    if (this.id === null || this.id !== requestId) return null;
    this.id = null;
    return Math.max(0, now - this.startedAt);
  }

  cancel(): void {
    this.id = null;
  }
}

/**
 * An automatic answer is asked of questions nobody pressed a key for, so it answers only what the project notes cover. A pending one that
 * comes back NOT_FOUND (nothing in the notes for it, or the question was not about this project), fails, or is superseded before it has
 * shown any text leaves no trace: the card is given back as it was. The question call never judges relevance, the answer does, quietly.
 * A question the person asked (the Answer key or a typed one) always shows its result.
 */
export function endsQuietly(s: AskState, action: AskAction | null): boolean {
  if (!hiddenPending(s) || action === null) return false;
  return action.type === 'error' || (action.type === 'done' && action.done.notFound !== null);
}

/** The words of the answer's status line and of the Ask button while an answer is written: one constant each. */
export const STATUS_WORKING = 'Thinking…';
export const STATUS_DONE = 'Dunnit';
export const STATUS_NOT_FOUND = 'Not found';
/** Said under a finished answer that the provider stopped before it was finished (the token limit). */
export const STATUS_CUT_SHORT =
  'This answer was cut short. The model stopped before it finished, so it may be incomplete.';

/**
 * The answer's status line, in the design system's words. `elapsedMs` is the time from sending the question to the
 * end of the answer; when it is not known the time is left out. Errors and the idle state have no status line.
 */
export function statusLine(status: AskStatus, notFound: string | null, elapsedMs: number | null): string | null {
  if (status === 'working') return STATUS_WORKING;
  if (status !== 'done') return null;
  const seconds = elapsedMs === null ? null : Math.max(0.1, Math.round(elapsedMs / 100) / 10).toFixed(1);
  if (notFound !== null) return seconds === null ? STATUS_NOT_FOUND : `${STATUS_NOT_FOUND}, ${seconds}s`;
  return seconds === null ? STATUS_DONE : `${STATUS_DONE} in ${seconds}s`;
}

/** What assistive technology hears when an answer ends: the status line, and for an answer cut short its notice too, so it is not heard as a whole one. */
export function liveStatus(
  status: AskStatus,
  notFound: string | null,
  elapsedMs: number | null,
  cutShort: boolean,
): string | null {
  const line = statusLine(status, notFound, elapsedMs);
  return line !== null && status === 'done' && cutShort ? `${line}. ${STATUS_CUT_SHORT}` : line;
}
