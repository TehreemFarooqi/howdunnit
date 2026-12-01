import type { BrowserWindow } from 'electron';
import { audioTest, type AudioTestOptions } from './audio-test';
import { createSecureWindow } from './secure-window';

// The audio test's hidden window. It is made for one test, never shown, never focused and not in the taskbar, and destroyed when the test
// ends: destroying its web contents is what stops the capture. It loads one page of ours that renders no outside content and may call one channel.

let win: BrowserWindow | null = null;

/** The test window's web contents id, or null when there is none. */
export function audioTestWindowId(): number | null {
  return win && !win.isDestroyed() ? win.webContents.id : null;
}

/** The fragment the page reads its options from. Built here, from values the schema has already bounded; the page treats it as untrusted anyway. */
export function audioTestFragment(options: AudioTestOptions): string {
  const parts = [`mic=${options.microphone ? '1' : '0'}`];
  if (options.microphone && options.micDeviceId) parts.push(`dev=${encodeURIComponent(options.micDeviceId)}`);
  return parts.join('&');
}

/** Makes the window for one test (any earlier one is destroyed first) and returns its web contents id. */
export function openAudioTestWindow(options: AudioTestOptions): number {
  destroyAudioTestWindow();
  const w = createSecureWindow(
    'audio-test',
    {
      show: false,
      width: 240,
      height: 120,
      skipTaskbar: true,
      focusable: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      frame: false,
    },
    undefined,
    audioTestFragment(options),
  );
  win = w;
  const wc = w.webContents;
  // Anything that is not the plain life of the page ends the test: it loaded once, so a later navigation or a crash is not its own.
  // Attached after the first load on purpose: the page's own first load is a main-frame navigation that is not an end, and nothing can tell a
  // second one before it finished from the first. A reload then (only a script of our own page could ask for one, as the navigation guard
  // blocks every other address) leaves the same window, still destroyed at the latest by the 30-second timer in main, so nothing is left unobserved.
  wc.once('did-finish-load', () => {
    wc.on('did-start-navigation', (details: { isMainFrame?: boolean; isSameDocument?: boolean }) => {
      if (win === w && details.isMainFrame && !details.isSameDocument) audioTest().end('navigation');
    });
  });
  wc.on('render-process-gone', () => {
    if (win === w) audioTest().end('crashed');
  });
  w.on('closed', () => {
    if (win === w) {
      win = null;
      audioTest().end('closed');
    }
  });
  return wc.id;
}

/** Destroys the test window if there is one. Safe to repeat. */
export function destroyAudioTestWindow(): void {
  const w = win;
  win = null;
  if (w && !w.isDestroyed()) w.destroy();
}
