import type { MeetingState } from './types';

/** A meeting is starting or listening. Idle and error are a meeting that has ended, or none. */
export function isMeetingRunning(state: MeetingState): boolean {
  return state === 'starting' || state === 'listening';
}

/**
 * A meeting is under way for what main allows: it is starting or listening, or a bar exists (just agreed and not started yet, or closing).
 * While it is, the main window may change only the bar's three settings and no key (T26), and a new agreement is refused.
 */
export function isMeetingActive(state: MeetingState, barExists: boolean): boolean {
  return isMeetingRunning(state) || barExists;
}
