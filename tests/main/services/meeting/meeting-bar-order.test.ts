import { beforeEach, describe, expect, it, vi } from 'vitest';

// Two facts the design relies on, tied together with the real overlay code: the service shows a bar that is not visible at `starting`
// (setMeetingActive(true)), so by the time it asks to hide the main window (onListening) the bar is already on screen.
const h = vi.hoisted(() => ({
  visible: false,
  calls: [] as string[],
}));

vi.mock('../../../../src/main/services/config/settings', () => ({
  settings: () => ({ get: () => ({ appearance: { theme: 'dark' } }) }),
}));
vi.mock('../../../../src/main/windows/secure-window', () => ({
  createSecureWindow: (_page: string, _options: unknown, beforeLoad: (w: unknown) => void) => {
    const win = {
      once: () => undefined,
      on: () => undefined,
      webContents: { on: () => undefined },
      isDestroyed: () => false,
      setContentProtection: () => undefined,
      setBounds: () => undefined,
      setAlwaysOnTop: () => undefined,
      isVisible: () => h.visible,
      isMinimized: () => false,
      showInactive: () => {
        h.visible = true;
        h.calls.push('bar-shown');
      },
      setFocusable: () => undefined,
      setSkipTaskbar: () => undefined,
    };
    beforeLoad(win);
    return win;
  },
}));

import { createFakeStt, fakeSttProvider } from '../../../e2e/app/fake-stt';
import type { SttProvider } from '../../../../src/main/services/stt/provider';
import { setup } from '../../../helpers/meeting-service';

beforeEach(() => {
  vi.resetModules();
  h.visible = false;
  h.calls.length = 0;
});

describe('the bar is on screen before the main window is hidden', () => {
  it('a hidden bar is shown at starting, so it is visible when the service hides the main window at listening', async () => {
    const overlay = await import('../../../../src/main/windows/overlay');
    overlay.createOverlay(
      {},
      { x: 0, y: 0, width: 1920, height: 1040 },
      {
        getDisplayMatching: (r: { x: number; y: number; width: number; height: number }) => ({ workArea: r }),
        on: () => undefined,
        removeListener: () => undefined,
      },
      { hideFromScreenShare: false },
    ); // made hidden: its page has not painted
    expect(h.visible).toBe(false);
    const provider: SttProvider = { ...fakeSttProvider, open: async (handlers) => createFakeStt(handlers, ['hello']) };
    let barVisibleWhenMainHides: boolean | null = null;
    const { svc } = setup({
      overlayId: () => 1,
      sttProvider: () => provider,
      captureSource: () => 'synthetic',
      onListening: () => {
        barVisibleWhenMainHides = h.visible;
        h.calls.push('main-hidden');
      },
      setMeetingActive: overlay.setOverlayMeetingActive, // the real function, not a stand-in
      now: () => 0,
    });
    await svc.start(1);
    expect(barVisibleWhenMainHides).toBe(true);
    expect(h.calls).toEqual(['bar-shown', 'main-hidden']);
    svc.stop();
  });
});
