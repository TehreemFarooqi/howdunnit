import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../../src/renderer/overlay/audio/meeting-capture', () => ({
  beginCapture: vi.fn(),
  endCapture: vi.fn(),
  startSource: vi.fn(),
  stopSource: vi.fn(),
}));
import {
  askFieldApi,
  onAnswerKey,
  onCollapseKey,
  onDetectedQuestion,
  openMainWindow,
  reportCollapsed,
  reportHeight,
  setBarSetting,
} from '../../../src/renderer/overlay/controller';

const off = (): void => undefined;
const api = {
  overlayResize: vi.fn(),
  overlayCollapse: vi.fn(),
  showMain: vi.fn(),
  settingsSet: vi.fn(),
  overlayAskInput: vi.fn(),
  onToggleCollapse: vi.fn(() => off),
  onForceAnswer: vi.fn(() => off),
  onAutoAnswer: vi.fn(() => off),
};
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.clearAllMocks();
  (globalThis as unknown as { window: unknown }).window = { howdunnit: api };
});

describe("the bar page's calls to main", () => {
  it('reports a height and drops a refusal', async () => {
    api.overlayResize.mockRejectedValue(new Error('refused'));
    reportHeight(320);
    await tick();
    expect(api.overlayResize).toHaveBeenCalledWith(320);
  });
  it('hands the reply to a change of shape back to the page', async () => {
    api.overlayCollapse.mockRejectedValueOnce(new Error('refused')).mockResolvedValueOnce(undefined);
    await expect(reportCollapsed(true)).rejects.toThrow('refused');
    await expect(reportCollapsed(false)).resolves.toBeUndefined();
    expect(api.overlayCollapse.mock.calls).toEqual([[true], [false]]);
  });
  it('opens the main window and drops a refusal', async () => {
    api.showMain.mockRejectedValue(new Error('refused'));
    openMainWindow();
    await tick();
    expect(api.showMain).toHaveBeenCalledTimes(1);
  });
  it('writes a bar setting as given', async () => {
    api.settingsSet.mockResolvedValue({});
    await setBarSetting({ meeting: { autoAnswer: false } });
    expect(api.settingsSet).toHaveBeenCalledWith({ meeting: { autoAnswer: false } });
  });
  it('listens for the two shortcuts and a detected question, and returns how to stop', () => {
    const cb = (): void => undefined;
    expect(onCollapseKey(cb)).toBe(off);
    expect(onAnswerKey(cb)).toBe(off);
    expect(onDetectedQuestion(cb)).toBe(off);
    expect(api.onToggleCollapse).toHaveBeenCalledWith(cb);
    expect(api.onForceAnswer).toHaveBeenCalledWith(cb);
    expect(api.onAutoAnswer).toHaveBeenCalledWith(cb);
  });
  it('gives the typed field its one call', async () => {
    api.overlayAskInput.mockResolvedValue(undefined);
    await askFieldApi.overlayAskInput(true);
    expect(api.overlayAskInput).toHaveBeenCalledWith(true);
  });
});
