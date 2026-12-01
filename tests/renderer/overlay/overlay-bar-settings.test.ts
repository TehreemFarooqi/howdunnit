import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../src/shared/constants';
vi.mock('../../../src/renderer/overlay/audio/meeting-capture', () => ({
  beginCapture: vi.fn(),
  endCapture: vi.fn(),
  startSource: vi.fn(),
  stopSource: vi.fn(),
}));
import { settingsSaveMessage } from '../../../src/renderer/common/settings-save';
import { hushBarSettingErrors, setBarSetting } from '../../../src/renderer/overlay/controller';
import { useOverlayStore } from '../../../src/renderer/overlay/store';

const api = { settingsSet: vi.fn(), settingsGet: vi.fn() };
const refused = new Error("Error invoking remote method 'settings:set': Error: Not available from this window.");

beforeEach(() => {
  vi.clearAllMocks();
  (globalThis as unknown as { window: unknown }).window = { howdunnit: api };
  useOverlayStore.setState({ settings: DEFAULT_SETTINGS, saveError: null });
});

describe('a setting the bar writes', () => {
  it('shows at once, and nothing is said when main saves it', async () => {
    api.settingsSet.mockResolvedValue(DEFAULT_SETTINGS);
    const done = setBarSetting({ overlay: { opacity: 0.6 } });
    expect(useOverlayStore.getState().settings?.overlay.opacity).toBe(0.6);
    await done;
    expect(api.settingsSet).toHaveBeenCalledWith({ overlay: { opacity: 0.6 } });
    expect(useOverlayStore.getState().saveError).toBeNull();
  });
  it("that main refuses shows the main window's sentence, and the menu goes back to what main holds", async () => {
    api.settingsSet.mockRejectedValue(refused);
    api.settingsGet.mockResolvedValue(DEFAULT_SETTINGS);
    await setBarSetting({ overlay: { opacity: 0.6 } });
    expect(useOverlayStore.getState().saveError).toBe(settingsSaveMessage(refused));
    expect(useOverlayStore.getState().settings?.overlay.opacity).toBe(DEFAULT_SETTINGS.overlay.opacity);
  });
  it('keeps the sentence when what main holds cannot be read back either', async () => {
    api.settingsSet.mockRejectedValue(refused);
    api.settingsGet.mockRejectedValue(new Error('gone'));
    await setBarSetting({ overlay: { fontSize: 20 } });
    expect(useOverlayStore.getState().saveError).toBe(settingsSaveMessage(refused));
  });
  it('clears an earlier refusal when the next write starts', async () => {
    useOverlayStore.setState({ saveError: 'Setting not saved: x' });
    api.settingsSet.mockResolvedValue(DEFAULT_SETTINGS);
    await setBarSetting({ meeting: { autoAnswer: false } });
    expect(useOverlayStore.getState().saveError).toBeNull();
  });
});

function later<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('two writes close together', () => {
  it('an older refusal after a newer accepted write shows nothing and keeps the newer value', async () => {
    const a = later<unknown>();
    api.settingsSet.mockReturnValueOnce(a.promise).mockResolvedValueOnce(DEFAULT_SETTINGS);
    api.settingsGet.mockResolvedValue(DEFAULT_SETTINGS);
    const first = setBarSetting({ overlay: { opacity: 0.5 } });
    await setBarSetting({ overlay: { opacity: 0.8 } });
    a.reject(refused);
    await first;
    expect(useOverlayStore.getState().saveError).toBeNull();
    expect(useOverlayStore.getState().settings?.overlay.opacity).toBe(0.8);
    expect(api.settingsGet).not.toHaveBeenCalled();
  });
  it('an older refusal and then a newer refusal show the newer sentence once', async () => {
    const a = later<unknown>();
    const b = later<unknown>();
    api.settingsSet.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
    api.settingsGet.mockResolvedValue(DEFAULT_SETTINGS);
    const first = setBarSetting({ overlay: { opacity: 0.5 } });
    const second = setBarSetting({ overlay: { fontSize: 20 } });
    a.reject(refused);
    await first;
    expect(useOverlayStore.getState().saveError).toBeNull();
    b.reject(new Error("Error invoking remote method 'settings:set': Error: Other reason."));
    await second;
    expect(useOverlayStore.getState().saveError).toBe('Setting not saved: Other reason.');
    expect(api.settingsGet).toHaveBeenCalledTimes(1);
  });
  it('a refusal that arrives after the menu closed leaves no line for the next time', async () => {
    const a = later<unknown>();
    api.settingsSet.mockReturnValueOnce(a.promise);
    api.settingsGet.mockResolvedValue(DEFAULT_SETTINGS);
    const first = setBarSetting({ overlay: { opacity: 0.5 } });
    hushBarSettingErrors();
    a.reject(refused);
    await first;
    expect(useOverlayStore.getState().saveError).toBeNull();
    expect(useOverlayStore.getState().settings?.overlay.opacity).toBe(DEFAULT_SETTINGS.overlay.opacity);
  });
});
