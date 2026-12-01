// Type-only: `npm run typecheck` checks it, Vitest does not run it.
import type { MeetingApi } from '../../../src/main/ipc/meeting';
import type { MeetingDeps } from '../../../src/main/services/meeting/meeting';

declare const noHolds: Omit<MeetingApi, 'autoDestinationHolds'>;
// An automatic answer's destination check cannot be missing from the meeting the channels call.
// @ts-expect-error autoDestinationHolds is required
export const api: MeetingApi = noHolds;

declare const noDestination: Omit<MeetingDeps, 'answerDestination'>;
// A meeting cannot be built without the destination its automatic answers are checked against.
// @ts-expect-error answerDestination is required
export const deps: MeetingDeps = noDestination;

declare const noEnded: Omit<MeetingDeps, 'onEnded'>;
// A meeting cannot be built without the hook that stops its answer when it ends.
// @ts-expect-error onEnded is required
export const deps2: MeetingDeps = noEnded;
