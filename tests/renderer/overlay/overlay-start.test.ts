import { beforeEach, describe, expect, it, vi } from 'vitest';

const capture = vi.hoisted(() => ({ beginCapture: vi.fn(), endCapture: vi.fn() }));
vi.mock('../../../src/renderer/overlay/audio/meeting-capture', () => capture);

const api = {
  settingsGet: vi.fn(),
  onSettingsChanged: vi.fn(),
  onMeetingState: vi.fn(() => () => undefined),
  onMeetingTranscript: vi.fn(() => () => undefined),
  onAutoPaused: vi.fn(() => () => undefined),
  onAnswerQuestion: vi.fn(() => () => undefined),
  meetingStatus: vi.fn(),
  meetingStart: vi.fn(),
  meetingStop: vi.fn(),
  meetingCaptureFailed: vi.fn(),
};

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  (globalThis as unknown as { window: unknown }).window = { howdunnit: api };
  api.settingsGet.mockResolvedValue({});
  api.meetingStatus.mockResolvedValue({ state: 'idle' });
  api.meetingStart.mockResolvedValue({ source: 'synthetic', microphone: true, meetingId: 1 });
});

describe('the bar page starts the meeting', () => {
  it('once, after its listeners are registered, and never again', async () => {
    const { openBar } = await import('../../../src/renderer/overlay/controller');
    await openBar();
    await openBar();
    expect(api.meetingStart).toHaveBeenCalledTimes(1);
    expect(api.onMeetingState.mock.invocationCallOrder[0]).toBeLessThan(api.meetingStart.mock.invocationCallOrder[0]);
    expect(api.onAnswerQuestion.mock.invocationCallOrder[0]).toBeLessThan(api.meetingStart.mock.invocationCallOrder[0]);
  });

  it('a rejected start is not retried and shows nothing', async () => {
    api.meetingStart.mockRejectedValue(new Error('The meeting was not started.'));
    const { openBar } = await import('../../../src/renderer/overlay/controller');
    const { useOverlayStore } = await import('../../../src/renderer/overlay/store');
    await openBar();
    await openBar();
    expect(api.meetingStart).toHaveBeenCalledTimes(1);
    expect(useOverlayStore.getState().notices).toEqual([]);
    expect(api.meetingStop).not.toHaveBeenCalled();
    expect(api.meetingCaptureFailed).not.toHaveBeenCalled();
  });
});
