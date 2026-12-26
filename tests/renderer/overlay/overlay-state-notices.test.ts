import { beforeEach, describe, expect, it } from 'vitest';
import type { MeetingStatus } from '../../../src/shared/types';
import { barView, type BarInput } from '../../../src/renderer/overlay/bar-view';
import { useOverlayStore } from '../../../src/renderer/overlay/store';
import { RECONNECTING_NOTHING_HEARD } from '../../../src/renderer/overlay/status';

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

beforeEach(() =>
  useOverlayStore.setState({ meeting: { state: 'idle' }, noticeSeq: 0, told: [], ownMeetingSeen: false }),
);

describe('what main says stops automatic answers', () => {
  it('is shown as a notice line', () => {
    expect(view({ ...listening, answerNotices: ['SENTENCE-1'] }).notices).toEqual(['SENTENCE-1']);
  });

  it('does not bring the bar back again for a sentence that went and came again', () => {
    const { setMeeting } = useOverlayStore.getState();
    for (const answerNotices of [['SENTENCE-1'], undefined, ['SENTENCE-1'], undefined, ['SENTENCE-1']])
      setMeeting({ ...listening, ...(answerNotices ? { answerNotices } : {}) });
    expect(useOverlayStore.getState().noticeSeq).toBe(1);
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

describe('a PC audio stream that is being opened again', () => {
  const lost: MeetingStatus = { ...listening, reconnecting: true, pcOn: true, micOn: false };

  it('is never called listening: the bar says it is reconnecting and that nothing is heard', () => {
    const v = view(lost);
    expect(v.stateWord).toBe('Reconnecting…');
    expect(v.capturing).toBe(false);
    expect(v.notices).toEqual([RECONNECTING_NOTHING_HEARD]);
    // The control still switches the source off, which ends the tries.
    expect(v.pc.state).toBe('on');
    expect(v.pc.disabled).toBe(false);
  });

  it('says only the PC audio is not heard while the microphone is', () => {
    const v = view({ ...lost, micOn: true });
    expect(v.capturing).toBe(true);
    expect(v.notices[0]).not.toBe(RECONNECTING_NOTHING_HEARD);
    expect(v.notices).toHaveLength(1);
  });

  it('brings a collapsed bar back', () => {
    const { setMeeting } = useOverlayStore.getState();
    setMeeting(listening);
    setMeeting(lost);
    expect(useOverlayStore.getState().noticeSeq).toBe(1);
  });
});

describe('a microphone stream that is being opened again', () => {
  const lost: MeetingStatus = { ...listening, micReconnecting: true, pcOn: true, micOn: true };

  it('is said, and the microphone is not called unavailable', () => {
    const v = view(lost);
    expect(v.notices).toHaveLength(1);
    expect(v.notices[0]).toMatch(/^Reconnecting .*microphone/);
    expect(v.mic.state).toBe('on');
    expect(v.stateWord).toBe('Listening');
  });

  it('alone, nothing is heard and the bar does not say it is listening or paused', () => {
    const v = view({ ...lost, pcOn: false });
    expect(v.notices).toEqual([RECONNECTING_NOTHING_HEARD]);
    expect(v.capturing).toBe(false);
    expect(v.stateWord).toBe('Reconnecting…');
  });
});
