import type { DeepPartial, MeetingDisclosure, Settings } from '../../../shared/types';
import { cleanIpcError } from '../../common/format';

// The before-you-start screen's state as a pure reducer, and its three flows as plain async functions. Nothing here talks to a window:
// the flows take the api and a dispatch. The words are written by main from the settings as they are now; this state only holds them
// and the one call that agrees to them.

export type SwitchName = 'microphone' | 'autoAnswer' | 'hideFromScreenShare';

/** What the screen waits for while the words are not safe to act on: a switch that was clicked, or the words being read again after a refusal. */
export type Busy = { kind: 'switch'; which: SwitchName; value: boolean } | { kind: 'reading' };

export type MeetingStartState =
  | { step: 'loading' }
  | { step: 'failed'; message: string }
  | { step: 'ready'; disclosure: MeetingDisclosure; error: string | null; busy: Busy | null; errorSeq?: number }
  | { step: 'agreeing'; disclosure: MeetingDisclosure; errorSeq?: number }
  | { step: 'done' };

export type MeetingStartAction =
  | { type: 'loaded'; disclosure: MeetingDisclosure }
  | { type: 'load-failed'; message: string }
  | { type: 'retry' }
  | { type: 'switch'; which: SwitchName; next: boolean }
  | { type: 'agree' }
  | { type: 'refused'; message: string }
  | { type: 'switch-failed'; message: string }
  | { type: 'agreed' };

export function meetingStartReducer(s: MeetingStartState, a: MeetingStartAction): MeetingStartState {
  switch (a.type) {
    case 'loaded':
      if (s.step === 'loading' || s.step === 'failed')
        return { step: 'ready', disclosure: a.disclosure, error: null, busy: null };
      // A reload (after a switch, a stored key or a refusal) replaces the words and keeps a refusal that is on screen,
      // unless the new words say something is missing: then the blocked block alone tells the person, so the refusal goes.
      if (s.step === 'ready') {
        const missing = a.disclosure.needsKey || !!a.disclosure.blocked;
        return {
          step: 'ready',
          disclosure: a.disclosure,
          error: missing ? null : s.error,
          busy: null,
          errorSeq: s.errorSeq,
        };
      }
      return s;
    case 'load-failed':
      return s.step === 'loading' || s.step === 'failed' || s.step === 'ready'
        ? { step: 'failed', message: a.message }
        : s;
    case 'retry':
      return s.step === 'failed' ? { step: 'loading' } : s;
    case 'switch':
      // From the click until the words for the new settings arrive, Start and both switches wait; a second click lands here and changes nothing.
      return s.step === 'ready' && s.busy === null
        ? { ...s, busy: { kind: 'switch', which: a.which, value: a.next } }
        : s;
    case 'agree':
      // Only with the words on screen, settled and no key missing and no unusable answers provider; a second press while the call is in flight lands here and changes nothing.
      return s.step === 'ready' && s.busy === null && !s.disclosure.needsKey && !s.disclosure.blocked
        ? { step: 'agreeing', disclosure: s.disclosure, errorSeq: s.errorSeq }
        : s;
    case 'refused':
      // Any refusal reads the words again; the sentence stays on screen meanwhile.
      // errorSeq counts refusals (and failed saves), so the screen can scroll to the sentence every time, also when it is the same sentence.
      return s.step === 'agreeing'
        ? {
            step: 'ready',
            disclosure: s.disclosure,
            error: a.message,
            busy: { kind: 'reading' },
            errorSeq: (s.errorSeq ?? 0) + 1,
          }
        : s;
    case 'switch-failed':
      // The save threw: nothing is waiting for words any more; the sentence is shown and the words are read again.
      return s.step === 'ready' ? { ...s, error: a.message, busy: null, errorSeq: (s.errorSeq ?? 0) + 1 } : s;
    case 'agreed':
      return s.step === 'agreeing' ? { step: 'done' } : s;
  }
}

/** The settings patch for one of the screen's three switches: the setting itself, the same one Settings, Meetings shows. */
export function switchPatch(which: SwitchName, next: boolean): DeepPartial<Settings> {
  return { meeting: { [which]: next } };
}

export interface MeetingStartApi {
  meetingDisclosure: (projectId: string) => Promise<MeetingDisclosure>;
  meetingAgree: (projectId: string, fingerprint: string) => Promise<void>;
}

/** Every read of the words has a number; only the latest one is used, so a slow earlier read cannot replace newer words. */
export interface ReadToken {
  current: number;
}

/** One call at a time: set while a switch is being saved or a start is being sent. */
export interface Flight {
  busy: boolean;
}

/** Read the words main wrote for the settings as they are now, and dispatch them (or why they could not be read). */
export async function loadWords(
  api: Pick<MeetingStartApi, 'meetingDisclosure'>,
  projectId: string,
  dispatch: (a: MeetingStartAction) => void,
  token: ReadToken,
): Promise<void> {
  const mine = ++token.current;
  try {
    const disclosure = await api.meetingDisclosure(projectId);
    if (token.current === mine) dispatch({ type: 'loaded', disclosure });
  } catch (err) {
    if (token.current === mine) dispatch({ type: 'load-failed', message: cleanIpcError(err) });
  }
}

export interface SwitchDeps {
  api: Pick<MeetingStartApi, 'meetingDisclosure'>;
  /** The project the words are for. */
  projectId: string;
  /** Saves a settings patch (the page's `update`); it resolves once main has handled it. */
  save: (patch: DeepPartial<Settings>) => Promise<void>;
  /** The state at the moment of the click. */
  state: MeetingStartState;
  dispatch: (a: MeetingStartAction) => void;
  token: ReadToken;
  flight: Flight;
}

/** A switch is the setting itself: save it, then read the words again so the words and the switches cannot disagree. */
export async function changeSwitch(d: SwitchDeps, which: SwitchName, next: boolean): Promise<void> {
  if (d.flight.busy || d.state.step !== 'ready' || d.state.busy !== null) return;
  d.flight.busy = true;
  // A read that started before the click must not end the waiting with the old words.
  d.token.current++;
  d.dispatch({ type: 'switch', which, next });
  try {
    try {
      await d.save(switchPatch(which, next));
    } catch (err) {
      d.dispatch({ type: 'switch-failed', message: cleanIpcError(err) });
    }
    await loadWords(d.api, d.projectId, d.dispatch, d.token);
  } finally {
    d.flight.busy = false;
  }
}

export interface AgreeDeps {
  api: MeetingStartApi;
  /** The project the agreement is for. */
  projectId: string;
  /** The state at the moment of the press: its fingerprint is the one sent. */
  state: MeetingStartState;
  dispatch: (a: MeetingStartAction) => void;
  token: ReadToken;
  flight: Flight;
  /** How many `meeting:ended` events the page has seen; read at the press. */
  mark: () => number;
  /** The start was accepted. Called even when the person has left the screen since; whether the view changes is the shell's rule. */
  onAgreed: (markAtPress: number) => void;
}

/** Send the fingerprint of the words on screen. A refusal is shown and the words are read again, whatever the refusal was. */
export async function agreeToStart(d: AgreeDeps): Promise<void> {
  const s = d.state;
  if (d.flight.busy || s.step !== 'ready' || s.busy !== null || s.disclosure.needsKey || s.disclosure.blocked) return;
  d.flight.busy = true;
  const fingerprint = s.disclosure.fingerprint;
  const markAtPress = d.mark();
  d.dispatch({ type: 'agree' });
  let accepted = false;
  try {
    await d.api.meetingAgree(d.projectId, fingerprint);
    accepted = true;
  } catch (err) {
    d.dispatch({ type: 'refused', message: cleanIpcError(err) });
    await loadWords(d.api, d.projectId, d.dispatch, d.token);
  } finally {
    d.flight.busy = false;
  }
  if (accepted) {
    d.dispatch({ type: 'agreed' });
    d.onAgreed(markAtPress);
  }
}
