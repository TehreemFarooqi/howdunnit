import type { ListenReason } from '../../../shared/account-reasons';
import type { SourceName } from '../../../shared/audio';
import type { SttHandlers, SttProvider, SttSession } from './provider';

// A speech provider in account mode: each open asks the account server for a pass for this meeting's stream and opens with it; while the
// stream is open it reports a minute every REPORT_EVERY_MS. A report the server refuses closes the stream and tells the meeting the code;
// a report that cannot be sent changes nothing. The pass goes straight to the provider and is kept nowhere.

export const REPORT_EVERY_MS = 60_000;

export interface Passes {
  token(meetingId: string, stream: SourceName): Promise<{ token: string; tag: string; sessionId: string }>;
  minute(sessionId: string): Promise<'continue' | ListenReason>;
}

export interface Timers {
  /** Calls fn every ms; the returned function stops it. */
  every(ms: number, fn: () => void): () => void;
}

const realTimers: Timers = {
  every: (ms, fn) => {
    const t = setInterval(fn, ms);
    return () => clearInterval(t);
  },
};

export function accountListening(
  inner: SttProvider,
  passes: Passes,
  o: { meetingId: string; reportEveryMs?: number; timers?: Timers },
): SttProvider {
  const timers = o.timers ?? realTimers;
  const every = o.reportEveryMs ?? REPORT_EVERY_MS;
  return {
    id: inner.id,
    name: inner.name,
    displayName: inner.displayName,
    needsApiKey: false,
    usesPasses: true,
    verify: () => inner.verify(),
    async open(handlers: SttHandlers, stream: SourceName = 'pc'): Promise<SttSession> {
      if (!inner.openWithGrant) throw new Error('open-failed');
      // Only the session id outlives the open: the pass goes straight to the provider and is not kept in any closure.
      const { sessionId, ...pass } = await passes.token(o.meetingId, stream);
      let ended = false;
      let stop: () => void = () => {};
      const session = await inner.openWithGrant(
        { token: pass.token, tag: pass.tag },
        {
          onTurn: (t) => {
            if (!ended) handlers.onTurn(t);
          },
          onClose: (reason) => {
            if (ended) return;
            ended = true;
            stop();
            handlers.onClose(reason);
          },
        },
      );
      const refused = (reason: ListenReason): void => {
        if (ended) return;
        ended = true;
        stop();
        session.close();
        if (handlers.onRefused) handlers.onRefused(reason);
        else handlers.onClose('error');
      };
      let inFlight = false;
      const report = (): void => {
        if (ended || inFlight) return;
        inFlight = true;
        passes
          .minute(sessionId)
          .then(
            (r) => {
              if (r !== 'continue') refused(r);
            },
            () => {},
          )
          // A handler that throws while the stream is being ended is contained here: the stream is already ended and no report is pending.
          .catch(() => {})
          .finally(() => {
            inFlight = false;
          });
      };
      // The socket can close (or be refused) before this line: then no timer is started at all.
      if (!ended) stop = timers.every(every, report);
      return {
        sendAudio: (frame) => !ended && session.sendAudio(frame),
        close: () => {
          if (ended) return;
          ended = true;
          stop();
          session.close();
        },
      };
    },
  };
}
