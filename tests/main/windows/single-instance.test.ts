import { describe, expect, it, vi } from 'vitest';
import { claimSingleInstance } from '../../../src/main/windows/single-instance';

function setup(lock: boolean, overlay: { visible: boolean; minimized?: boolean } | null = null) {
  let listener: ((...a: unknown[]) => void) | null = null;
  const app = {
    requestSingleInstanceLock: vi.fn(() => lock),
    quit: vi.fn(),
    on: vi.fn((_e: string, f: (...a: unknown[]) => void) => void (listener = f)),
  };
  const ov = overlay && {
    isVisible: () => overlay.visible,
    isMinimized: () => overlay.minimized === true,
    restore: vi.fn(() => void (overlay.minimized = false)),
    showInactive: vi.fn(() => void (overlay.visible = true)),
    show: vi.fn(),
    focus: vi.fn(),
  };
  const windows = { showMain: vi.fn(), overlay: vi.fn(() => ov) };
  return {
    app,
    windows,
    ov,
    claim: (onLink?: (l: string) => void) => claimSingleInstance(app, windows, onLink),
    fire: (...a: unknown[]) => listener?.(...a),
  };
}

describe('claimSingleInstance', () => {
  it('refused lock: quits, registers nothing, touches no window', () => {
    const s = setup(false);
    expect(s.claim()).toBe(false);
    expect(s.app.quit).toHaveBeenCalledTimes(1);
    expect(s.app.on).not.toHaveBeenCalled();
    expect(s.windows.showMain).not.toHaveBeenCalled();
  });

  it('granted lock: no quit, and a second instance brings the main window forward', () => {
    const s = setup(true);
    expect(s.claim()).toBe(true);
    expect(s.app.quit).not.toHaveBeenCalled();
    s.fire({}, ['--evil'], 'C://somewhere');
    expect(s.windows.showMain).toHaveBeenCalledTimes(1);
    expect(s.windows.showMain).toHaveBeenCalledWith(); // nothing from the second instance is passed on
  });

  it('shows a hidden overlay without focus', () => {
    const s = setup(true, { visible: false });
    s.claim();
    s.fire();
    expect(s.ov!.showInactive).toHaveBeenCalledTimes(1);
    expect(s.ov!.show).not.toHaveBeenCalled();
    expect(s.ov!.focus).not.toHaveBeenCalled();
  });

  it('restores a minimized overlay and shows it without focus', () => {
    const s = setup(true, { visible: false, minimized: true });
    s.claim();
    s.fire();
    expect(s.ov!.restore).toHaveBeenCalledTimes(1);
    expect(s.ov!.showInactive).toHaveBeenCalledTimes(1);
    expect(s.ov!.show).not.toHaveBeenCalled();
    expect(s.ov!.focus).not.toHaveBeenCalled();
  });

  it('leaves a visible overlay alone, and creates none when there is none', () => {
    const v = setup(true, { visible: true });
    v.claim();
    v.fire();
    expect(v.ov!.showInactive).not.toHaveBeenCalled();
    const none = setup(true);
    none.claim();
    none.fire();
    expect(none.windows.overlay).toHaveBeenCalled();
    expect(none.windows.showMain).toHaveBeenCalledTimes(1);
  });

  it('passes a howdunnit:// argument of the second launch to onLink, and nothing else', () => {
    const s = setup(true);
    const links: string[] = [];
    s.claim((l) => links.push(l));
    s.fire({}, ['C:\\app.exe', '--flag', 'howdunnit://signed-in?code=x&state=y']);
    s.fire({}, ['C:\\app.exe', 'https://evil.test']);
    s.fire({}, ['C:\\app.exe', 'HOWDUNNIT://x']);
    expect(links).toEqual(['howdunnit://signed-in?code=x&state=y']);
    expect(s.windows.showMain).toHaveBeenCalledTimes(3);
  });
});
