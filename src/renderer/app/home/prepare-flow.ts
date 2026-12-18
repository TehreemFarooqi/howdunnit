import type { PrepareDisclosure } from '../../../shared/types';

// The prepare sheet's flow as a pure reducer. Nothing here talks to main: Home does, and dispatches what came back.
// Leaving the sheet (close, Escape, Cancel) only moves the state to idle: no consent is written and nothing is sent.

export type PrepareState =
  | { step: 'idle' }
  | { step: 'picking' }
  | { step: 'sheet'; projectId: string; disclosure: PrepareDisclosure; error: string | null }
  /** Carries the sheet's content so a failure can go back to it. */
  | { step: 'submitting'; projectId: string; disclosure: PrepareDisclosure }
  /** The account has no plan yet: the plan step is open for the same project, and paying for one starts the prepare again by itself. */
  | { step: 'plan'; projectId: string; disclosure: PrepareDisclosure };

export type PrepareAction =
  | { type: 'pick' }
  | { type: 'cancelled' }
  | { type: 'opened'; projectId: string; disclosure: PrepareDisclosure }
  | { type: 'submit' }
  | { type: 'failed'; message: string }
  | { type: 'needs-plan' }
  | { type: 'plan-paid' }
  | { type: 'close' }
  | { type: 'done' };

export function prepareReducer(s: PrepareState, a: PrepareAction): PrepareState {
  switch (a.type) {
    case 'pick':
      return s.step === 'idle' ? { step: 'picking' } : s;
    case 'cancelled':
      return s.step === 'picking' ? { step: 'idle' } : s;
    case 'opened':
      return s.step === 'idle' || s.step === 'picking'
        ? { step: 'sheet', projectId: a.projectId, disclosure: a.disclosure, error: null }
        : s;
    // A second click while a request is in flight lands here with the step already 'submitting' and changes nothing.
    case 'submit':
      return s.step === 'sheet' ? { step: 'submitting', projectId: s.projectId, disclosure: s.disclosure } : s;
    case 'failed':
      return s.step === 'submitting'
        ? { step: 'sheet', projectId: s.projectId, disclosure: s.disclosure, error: a.message }
        : s;
    case 'needs-plan':
      return s.step === 'submitting' ? { step: 'plan', projectId: s.projectId, disclosure: s.disclosure } : s;
    case 'plan-paid':
      return s.step === 'plan' ? { step: 'submitting', projectId: s.projectId, disclosure: s.disclosure } : s;
    case 'close':
      return s.step === 'sheet' || s.step === 'submitting' || s.step === 'plan' ? { step: 'idle' } : s;
    case 'done':
      return s.step === 'submitting' ? { step: 'idle' } : s;
  }
}

/** The one call the sheet makes: a project id and the fingerprint the sheet showed (provider, model and endpoint, made in main). No text, no path. */
export function buildRequest(s: Pick<Extract<PrepareState, { step: 'sheet' }>, 'projectId' | 'disclosure'>): {
  projectId: string;
  fingerprint: string;
} {
  return { projectId: s.projectId, fingerprint: s.disclosure.fingerprint };
}

/** Which of `count` controls inside the sheet gets focus after Tab (or Shift+Tab). `current` is -1 when focus is on the heading or outside the list. */
export function cycleIndex(count: number, current: number, shift: boolean): number {
  if (current < 0) return shift ? count - 1 : 0;
  return (current + (shift ? -1 : 1) + count) % count;
}
