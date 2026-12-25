import { beforeEach, describe, expect, it } from 'vitest';
import type { MeetingStatus } from '../../../src/shared/types';
import { barView, type BarInput } from '../../../src/renderer/overlay/bar-view';
import { useOverlayStore } from '../../../src/renderer/overlay/store';

const listening: MeetingStatus = { state: 'listening', meetingId: 1, projectId: 'p1' };
const view = (meeting: MeetingStatus, over: Partial<BarInput> = {}) =>
  barView({
    meeting,
    ownMeetingSeen: true,
    notices: [],
    failed: { pc: false, mic: false },
    turns: [],
    settings: null,
    level: 0,
    autoPaused: false,
    expanded: false,
    answering: false,
    ...over,
  });

beforeEach(() => useOverlayStore.setState({ meeting: { state: 'idle' }, noticeSeq: 0, ownMeetingSeen: false }));

describe('what main says stops automatic answers', () => {
  it('is shown as a notice line', () => {
    expect(view({ ...listening, answerNotices: ['SENTENCE-1'] }).notices).toEqual(['SENTENCE-1']);
  });

  it('brings a collapsed bar back once for each new sentence, not at every state', () => {
    const { setMeeting } = useOverlayStore.getState();
    setMeeting(listening);
    expect(useOverlayStore.getState().noticeSeq).toBe(0);
    setMeeting({ ...listening, answerNotices: ['SENTENCE-1'] });
    setMeeting({ ...listening, answerNotices: ['SENTENCE-1'] });
    expect(useOverlayStore.getState().noticeSeq).toBe(1);
    setMeeting({ ...listening, answerNotices: ['SENTENCE-1', 'SENTENCE-2'] });
    expect(useOverlayStore.getState().noticeSeq).toBe(2);
  });
});
