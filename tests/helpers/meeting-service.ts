import { vi } from 'vitest';
import { MeetingService, type MeetingDeps } from '../../src/main/services/meeting/meeting';
import { RECONNECT_LIMIT_MS } from '../../src/main/services/meeting/meeting-audio';
import type { SttHandlers, SttProvider, SttSession } from '../../src/main/services/stt/provider';
import { type MeetingAgreement } from '../../src/main/services/meeting/meeting-agreement';
import type { MeetingStatus, MeetingTranscript } from '../../src/shared/types';
import { MEETING_HOOKS } from './meeting-fakes';

export const OVERLAY = 7;
/** The status facts of the two sources: the meeting did not agree to the microphone; it agreed and it is live; it agreed but it could not be heard. */
export const NO_MIC = { pcOn: true, pcUnavailable: false, micOn: false, micUnavailable: false };
export const MIC_LIVE = { pcOn: true, pcUnavailable: false, micOn: true, micUnavailable: false };
export const MIC_LOST = { pcOn: true, pcUnavailable: false, micOn: true, micUnavailable: true };
export const frame = (): ArrayBuffer => new ArrayBuffer(2560);
export const note = (over: Partial<MeetingAgreement> = {}): MeetingAgreement => ({
  projectId: 'p1',
  microphone: false,
  autoAnswer: false,
  hideFromScreenShare: false,
  destination: '',
  ...over,
});

/** The speech service goes away and stays away: the stream reports its close, and the whole time for opening it again passes. */
export function goneForGood(stream: unknown, reason: 'closed' | 'error' = 'error'): void {
  vi.useFakeTimers();
  try {
    (stream as SttHandlers).onClose(reason);
    vi.advanceTimersByTime(RECONNECT_LIMIT_MS);
  } finally {
    vi.useRealTimers();
  }
}

export function setup(over: Partial<MeetingDeps> = {}, openImpl?: (h: SttHandlers) => Promise<SttSession>) {
  const states: MeetingStatus[] = [];
  const transcripts: MeetingTranscript[] = [];
  const passive: boolean[] = [];
  const active: boolean[] = [];
  let handlers!: SttHandlers;
  const session = { sendAudio: vi.fn(() => true), close: vi.fn() } satisfies SttSession;
  const open = vi.fn(openImpl ?? (async (h: SttHandlers) => ((handlers = h), session)));
  const provider = { id: 'p', displayName: 'p', needsApiKey: true, verify: vi.fn(), open } as unknown as SttProvider;
  let clock = 1000;
  const deps: MeetingDeps = {
    ...MEETING_HOOKS,
    overlayId: () => OVERLAY,
    sttProvider: () => provider,
    sttName: () => 'Deepgram',
    hasKey: () => true,
    takeAgreement: () => note(),
    activeProject: () => 'p1',
    captureSource: () => 'loopback',
    windowChars: () => 4000,
    emitState: (s) => states.push(s),
    emitTranscript: (t) => transcripts.push(t),
    setPassive: (on) => passive.push(on),
    setMeetingActive: (on) => active.push(on),
    now: () => clock,
    recordLatency: vi.fn(),
    ...over,
  };
  const svc = new MeetingService(deps);
  return {
    svc,
    deps,
    states,
    transcripts,
    passive,
    active,
    open,
    session,
    handlers: () => handlers,
    tick: (ms: number) => (clock += ms),
  };
}
