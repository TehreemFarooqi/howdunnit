import { describe, expect, it, vi } from 'vitest';
import { askTracker } from '../../../src/main/services/ask/ask-tracker';
import * as reg from '../../../src/main/services/registry';

// The registry only holds one instance of each service, so the services and their wiring are stubbed: nothing here loads the main-process graph.
vi.mock('../../../src/main/services/meeting/meeting', () => ({
  MeetingService: class {
    constructor(readonly deps: unknown) {}
  },
}));
vi.mock('../../../src/main/services/notes/notes', () => ({
  NotesService: class {
    constructor(readonly deps: unknown) {}
  },
}));
vi.mock('../../../src/main/services/meeting/meeting-wiring', () => ({
  realMeetingDeps: vi.fn(() => ({})),
  barWatchFor: vi.fn(),
  overlayGoneFor: vi.fn(),
}));
vi.mock('../../../src/main/services/notes/notes-wiring', () => ({ realNotesDeps: vi.fn(() => ({})) }));

describe('the shared instances of the main process', () => {
  it('are one meeting service, one notes service and one ask tracker', () => {
    expect(reg.getMeeting()).toBe(reg.getMeeting());
    expect(reg.getNotes()).toBe(reg.getNotes());
    expect(reg.askTracker).toBe(askTracker);
  });
});
