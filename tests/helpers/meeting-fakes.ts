import { vi } from 'vitest';
import type { MeetingApi } from '../../src/main/ipc/meeting';
import type { MeetingDeps } from '../../src/main/services/meeting/meeting';

/**
 * The hooks every meeting service needs: the answer destination its automatic answers are checked against, and the two ends. Spread first, so a test's
 * own values win. The empty destination matches a note that names none.
 */
export const MEETING_HOOKS: Pick<MeetingDeps, 'answerDestination' | 'onEnded' | 'onEnd'> = {
  answerDestination: () => '',
  onEnded: () => undefined,
  onEnd: () => undefined,
};

/**
 * A meeting API with every method: a listening meeting with nothing heard, no project of its own, no held question, a destination that
 * holds and an Answer key whose call gives nothing. Spread first and override what the test is about.
 */
export function fakeMeetingApi() {
  return {
    start: vi.fn(async (_senderId: number) => ({
      ok: true as const,
      source: 'loopback' as const,
      microphone: false,
      meetingId: 1,
    })),
    stop: vi.fn(),
    status: vi.fn(() => ({ state: 'listening' as const })),
    acceptAudio: vi.fn((_senderId: number, _frame: unknown, _source: 'others' | 'you') => true),
    askInput: vi.fn((): { query: string; heard: string[] } | null => null),
    beginAsk: vi.fn((_trigger?: 'manual' | 'auto', _startedAt?: number) => ({
      firstToken: vi.fn(),
      noteAnswer: vi.fn(),
    })),
    captureFailed: vi.fn(),
    setSource: vi.fn(() => true),
    projectId: vi.fn((): string | null => null),
    takeAutoInput: vi.fn((): ReturnType<MeetingApi['takeAutoInput']> => null),
    autoDestinationHolds: vi.fn(() => true),
    activeTopic: vi.fn(() => ({ ids: [] as string[], titles: [] as string[] })),
    topicSettled: vi.fn(() => Promise.resolve()),
    writeOutAsk: vi.fn(async (): ReturnType<MeetingApi['writeOutAsk']> => null),
    noteAsked: vi.fn((_query: string) => vi.fn()),
    accountRun: vi.fn((): ReturnType<MeetingApi['accountRun']> => null),
  } satisfies MeetingApi;
}
