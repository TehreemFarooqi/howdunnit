import { describe, expect, it, vi } from 'vitest';
import type { AudioSources } from '../../../../src/main/services/meeting/meeting-audio';
import { MeetingRun, noCounts } from '../../../../src/main/services/meeting/meeting-run';

const note = {
  projectId: 'p1',
  microphone: true,
  autoAnswer: true,
  hideFromScreenShare: false,
  destination: 'anthropic',
};
const make = (over: Partial<ConstructorParameters<typeof MeetingRun>[0]> = {}) =>
  new MeetingRun({
    id: 3,
    owner: 7,
    note,
    audio: {} as AudioSources,
    speechName: 'Speech',
    openFailed: 'OPEN-FAILED',
    onTopicsMoved: () => undefined,
    listening: () => true,
    account: null,
    counts: noCounts(),
    deps: { now: () => 0, windowChars: () => 4000, answerDestination: () => 'anthropic' },
    ...over,
  });

describe("one meeting's state", () => {
  it('names its meeting, its bar and its project, and has heard nothing; automatic answers are the setting, not the note', () => {
    const run = make();
    expect([run.id, run.owner, run.project]).toEqual([3, 7, 'p1']);
    expect(run).not.toHaveProperty('agreedAuto');
    expect(run).not.toHaveProperty('wantMic'); // the agreement's microphone is held once, by the meeting's AudioSources
    expect(run.agreedDestination).toBe('anthropic');
    expect(run.tail.turns()).toEqual([]);
    expect(run.echoed.size).toBe(0);
    expect(run.hotkeyAt).toBeNull();
    expect(run.destinationHeld).toBe(false); // set once the meeting listens; a change of destination ends it for the meeting
  });

  it('searches topics in its own project', async () => {
    const topicSearch = vi.fn((_text: string, _projectId: string) => []);
    const run = make({ topicSearch });
    run.topic.onFinalTurn('how does the worker retry');
    await run.topic.settled();
    expect(topicSearch.mock.calls.at(-1)?.[1]).toBe('p1');
  });

  it('release stops the warm-up and logs its counts in numbers only', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const run = make();
    const warm = new AbortController();
    run.warmAbort = warm;
    run.topic.recordAnswer();
    run.release();
    expect(warm.signal.aborted).toBe(true);
    expect(log.mock.calls.map((c) => String(c[0]))).toEqual(['[meeting] answers: 1, gaps: 0']);
    log.mockRestore();
  });
});
