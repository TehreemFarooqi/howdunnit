import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { AskOutcome } from '../../shared/types';
import {
  AskTimer,
  AutoDeferral,
  askReducer,
  autoAnswerAction,
  endsQuietly,
  hiddenPending,
  initialAsk,
  manualBlocked,
  nextRequestId,
  routeAnswerEvent,
  settleStart,
  shownRequestId,
  visibleState,
  type AskAction,
  type AskOrigin,
  type AskState,
} from './ask-state';

/**
 * Binds the preload's answer events to one answer state. The routing rules (drop events of a stopped or replaced
 * request) live in ask-state.ts; this is only wiring. An answer still in flight when the component unmounts is cancelled.
 * `ask` answers a typed question; `askHeard` answers what the meeting just heard (main supplies the question).
 * Both draw ids from the one nextRequestId counter, so main's shared tracker can supersede and cancel across them.
 */
interface Meta {
  requestId: number | null;
  asked: string | null;
  elapsedMs: number | null;
}
const NO_META: Meta = { requestId: null, asked: null, elapsedMs: null };

export function useAsk(): {
  state: AskState;
  ask(projectId: string, question: string): void;
  askHeard(projectId: string | null): void;
  /** A question was detected in the meeting: answer it unless that would replace an answer that is already showing. */
  askAuto(projectId: string | null, allowed?: () => boolean): void;
  /** True when a typed question or the hotkey must wait for the answer in flight. */
  blocked: boolean;
  cancel(): void;
  /** Closes the answer on screen: cancels it if it is still being written, then clears it whatever state it was in. */
  dismiss(): void;
  /** The id of the request whose answer is on screen; null when none is. Lets a page match what main sent about that request. */
  requestId: number | null;
  /** Milliseconds from sending the question to the first `done` event of that request; null while working and when idle. */
  elapsedMs: number | null;
  /** The typed question of the current answer, trimmed as sent; null for a heard question (main supplies that one). */
  asked: string | null;
} {
  const [state, dispatch] = useReducer(askReducer, initialAsk);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [asked, setAsked] = useState<string | null>(null);
  const [requestId, setRequestId] = useState<number | null>(null);
  /** Times the current request from sending to its first `done`. */
  const timer = useRef(new AskTimer());
  const current = useRef<number | null>(null);
  const working = useRef(false);
  working.current = state.status === 'working';
  const stateRef = useRef(state);
  stateRef.current = state;
  const origin = useRef<AskOrigin | null>(null);
  /** Counts the automatic answers that came back NOT_FOUND and were dropped without a card: a question heard meanwhile is started then, as after a finished answer. */
  const [quiet, setQuiet] = useState(0);
  /** A question detected while an answer was showing: started when that answer ends, if still fresh. */
  const deferred = useRef(new AutoDeferral());

  /** What the card shows next to its answer, kept for the card an automatic answer is pending in front of. */
  const shownMeta = useRef<Meta>(NO_META);
  shownMeta.current = { requestId, asked, elapsedMs };
  const behindMeta = useRef<Meta>(NO_META);

  /** Every action goes through here, so the state read between renders is the one the reducer holds. */
  const apply = useCallback((a: AskAction) => {
    stateRef.current = askReducer(stateRef.current, a);
    dispatch(a);
  }, []);

  /**
   * A pending automatic answer ended without showing anything (NOT_FOUND, an error, or main dropped it): the request is over and the card is given
   * back as it was, with its question and timing. Nothing is shown or announced, and a bar that is collapsed stays collapsed.
   */
  const endPending = useCallback(() => {
    current.current = null;
    working.current = false;
    timer.current.cancel();
    setElapsedMs(behindMeta.current.elapsedMs);
    setAsked(behindMeta.current.asked);
    setRequestId(behindMeta.current.requestId);
    apply({ type: 'restore' });
    setQuiet((n) => n + 1);
  }, [apply]);

  useEffect(() => {
    const api = window.howdunnit;
    const send = (a: AskAction | null): void => {
      if (a) apply(a);
    };
    const off = [
      api.onAnswerDelta((e) => send(routeAnswerEvent(current.current, 'delta', e))),
      api.onAnswerReference((e) => send(routeAnswerEvent(current.current, 'reference', e))),
      api.onAnswerDone((e) => {
        const a = routeAnswerEvent(current.current, 'done', e);
        if (a) {
          const ms = timer.current.finish(e.requestId, performance.now());
          if (ms !== null) setElapsedMs(ms);
        }
        if (endsQuietly(stateRef.current, a)) return endPending();
        send(a);
      }),
      api.onAnswerError((e) => {
        const a = routeAnswerEvent(current.current, 'error', e);
        if (endsQuietly(stateRef.current, a)) return endPending();
        send(a);
      }),
    ];
    return () => {
      off.forEach((f) => f());
      const id = current.current;
      if (id !== null && working.current) void api.askCancel(id).catch(() => undefined);
      current.current = null;
    };
  }, [apply, endPending]);

  const begin = useCallback(
    (projectId: string | null, by: AskOrigin, call: (requestId: number) => Promise<AskOutcome>) => {
      const requestId = nextRequestId();
      current.current = requestId;
      origin.current = by;
      // An automatic answer starts pending: the card keeps what it shows now, and gets it back if the answer ends without text.
      if (by === 'auto' && !hiddenPending(stateRef.current))
        behindMeta.current = stateRef.current.status === 'idle' ? NO_META : shownMeta.current;
      timer.current.begin(requestId, performance.now());
      setElapsedMs(null);
      setAsked(null);
      setRequestId(requestId);
      deferred.current.clear(); // a new Ask of any kind makes a held question stale
      working.current = true; // before the next render, so an unmount right after the call still cancels
      apply({ type: 'start', projectId, auto: by === 'auto' }); // stateRef too, so a detected question arriving before the render sees this Ask
      call(requestId).then(
        (result) => {
          const a = settleStart(current.current, requestId, { ok: true, result });
          if (a && a.type === 'done') {
            const ms = timer.current.finish(requestId, performance.now());
            if (ms !== null) setElapsedMs(ms);
          }
          if (endsQuietly(stateRef.current, a)) return endPending();
          if (a) apply(a);
          // An automatic answer that main dropped (a manual Ask took the question, or the meeting ended) leaves nothing to show.
          else if (by === 'auto' && result.kind === 'superseded' && current.current === requestId) {
            if (hiddenPending(stateRef.current)) return endPending();
            current.current = null;
            working.current = false;
            apply({ type: 'cancel' });
          }
        },
        (error: unknown) => {
          const a = settleStart(current.current, requestId, { ok: false, error });
          if (endsQuietly(stateRef.current, a)) return endPending();
          if (a) apply(a);
        },
      );
    },
    [apply, endPending],
  );

  const ask = useCallback(
    (projectId: string, question: string) => {
      begin(projectId, 'manual', (requestId) => window.howdunnit.askStart(projectId, question, requestId));
      setAsked(question.trim());
    },
    [begin],
  );
  const askHeard = useCallback(
    (projectId: string | null) => begin(projectId, 'manual', (requestId) => window.howdunnit.meetingAsk(requestId)),
    [begin],
  );
  const askAuto = useCallback(
    (projectId: string | null, allowed: () => boolean = () => true) => {
      if (autoAnswerAction(stateRef.current, origin.current) === 'ignore') {
        if (projectId) deferred.current.hold(Date.now(), projectId, allowed);
        return;
      }
      begin(projectId, 'auto', (requestId) => window.howdunnit.meetingAsk(requestId, true));
    },
    [begin],
  );

  // The answer ended (done, NOT_FOUND or error): start the question that was heard meanwhile, if it is still fresh.
  const seenQuiet = useRef(0);
  useEffect(() => {
    const dropped = quiet !== seenQuiet.current;
    seenQuiet.current = quiet;
    if (state.status !== 'done' && state.status !== 'error' && !dropped) return;
    const projectId = deferred.current.take(Date.now());
    if (projectId) begin(projectId, 'auto', (requestId) => window.howdunnit.meetingAsk(requestId, true));
  }, [state.status, quiet, begin]);

  const cancel = useCallback(() => {
    deferred.current.clear();
    const requestId = current.current;
    current.current = null;
    working.current = false;
    timer.current.cancel();
    setElapsedMs(null);
    if (requestId !== null) void window.howdunnit.askCancel(requestId);
    apply({ type: 'cancel' });
  }, [apply]);

  const dismiss = useCallback(() => {
    if (working.current) cancel(); // only a request still being written is cancelled in main
    deferred.current.clear();
    timer.current.cancel();
    current.current = null;
    setAsked(null);
    setRequestId(null);
    apply({ type: 'dismiss' });
  }, [apply, cancel]);

  // While an automatic answer is pending the card shows what it showed before, with that card's own question and timing.
  const hidden = hiddenPending(state);
  const shown = visibleState(state);
  const meta = hidden ? behindMeta.current : { requestId, asked, elapsedMs };
  return {
    state: shown,
    ask,
    askHeard,
    askAuto,
    blocked: manualBlocked(state, origin.current),
    cancel,
    dismiss,
    requestId: shownRequestId(shown.status, meta.requestId),
    asked: shown.status === 'idle' ? null : meta.asked,
    elapsedMs: shown.status === 'done' ? meta.elapsedMs : null,
  };
}
