import type { SttSession } from '../stt/provider';

/** A step of a meeting that must not stop the steps after it. A failure is logged by the step's fixed name, never with the error. */
export type MeetingStep =
  | 'show-topics'
  | 'warm-topics'
  | 'warm-cache'
  | 'on-listening'
  | 'emit-state'
  | 'emit-transcript'
  | 'auto-paused'
  | 'close-session'
  | 'set-passive'
  | 'set-meeting-active'
  | 'on-ended'
  | 'on-end'
  | 'report-run';

export function attempt(step: MeetingStep, f: () => void): void {
  try {
    f();
  } catch {
    console.warn(`[meeting] ${step} failed`);
  }
}

export function attemptValue<T>(f: () => T, fallback: T): T {
  try {
    return f();
  } catch {
    return fallback;
  }
}

export function closeQuietly(session: SttSession): void {
  attempt('close-session', () => session.close());
}
