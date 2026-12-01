import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  end: vi.fn(),
  wins: [] as Array<{
    destroyed: boolean;
    destroy: ReturnType<typeof vi.fn>;
    fire(target: 'wc' | 'win', name: string, ...args: unknown[]): void;
  }>,
}));

vi.mock('../../../src/main/windows/audio-test', () => ({ audioTest: () => ({ end: h.end }) }));
vi.mock('../../../src/main/windows/secure-window', () => ({
  createSecureWindow: () => {
    const handlers: Record<string, Array<(...a: unknown[]) => void>> = {};
    const add = (prefix: string, once: boolean) => (name: string, fn: (...a: unknown[]) => void) => {
      const key = `${prefix}:${name}`;
      (handlers[key] ??= []).push(
        once
          ? (...a) => {
              handlers[key] = handlers[key].filter((f) => f !== fn);
              fn(...a);
            }
          : fn,
      );
    };
    const win = {
      destroyed: false,
      destroy: vi.fn(() => {
        win.destroyed = true;
      }),
      isDestroyed: () => win.destroyed,
      on: add('win', false),
      webContents: { id: 77, on: add('wc', false), once: add('wc', true) },
      fire(target: 'wc' | 'win', name: string, ...args: unknown[]) {
        for (const f of [...(handlers[`${target}:${name}`] ?? [])]) f(...args);
      },
    };
    h.wins.push(win);
    return win;
  },
}));

import { destroyAudioTestWindow, openAudioTestWindow } from '../../../src/main/windows/audio-test-window';

beforeEach(() => {
  destroyAudioTestWindow();
  h.end.mockClear();
  h.wins.length = 0;
});

describe('the hooks on the audio test window', () => {
  it('a navigation after the first load ends the test as "navigation"; the first load and a same-document change do not', () => {
    expect(openAudioTestWindow({ microphone: true, micDeviceId: null })).toBe(77);
    const w = h.wins[0];
    w.fire('wc', 'did-start-navigation', { isMainFrame: true, isSameDocument: false });
    expect(h.end).not.toHaveBeenCalled(); // before the first load finished: its own load
    w.fire('wc', 'did-finish-load');
    w.fire('wc', 'did-start-navigation', { isMainFrame: true, isSameDocument: true });
    w.fire('wc', 'did-start-navigation', { isMainFrame: false, isSameDocument: false });
    expect(h.end).not.toHaveBeenCalled();
    w.fire('wc', 'did-start-navigation', { isMainFrame: true, isSameDocument: false });
    expect(h.end).toHaveBeenCalledExactlyOnceWith('navigation');
  });

  it('a crash of the render process ends the test as "crashed"', () => {
    openAudioTestWindow({ microphone: false, micDeviceId: null });
    h.wins[0].fire('wc', 'render-process-gone');
    expect(h.end).toHaveBeenCalledExactlyOnceWith('crashed');
  });

  it('closing the window ends the test as "closed"', () => {
    openAudioTestWindow({ microphone: false, micDeviceId: null });
    h.wins[0].fire('win', 'closed');
    expect(h.end).toHaveBeenCalledExactlyOnceWith('closed');
  });

  it('the gate ending the test destroys the window, and a hook of an older window ends nothing', () => {
    openAudioTestWindow({ microphone: false, micDeviceId: null });
    const first = h.wins[0];
    openAudioTestWindow({ microphone: false, micDeviceId: null }); // the first is destroyed by the second
    expect(first.destroy).toHaveBeenCalledTimes(1);
    first.fire('wc', 'render-process-gone');
    first.fire('win', 'closed');
    expect(h.end).not.toHaveBeenCalled();
    destroyAudioTestWindow();
    expect(h.wins[1].destroy).toHaveBeenCalledTimes(1);
    destroyAudioTestWindow(); // safe to repeat
    expect(h.wins[1].destroy).toHaveBeenCalledTimes(1);
  });
});
