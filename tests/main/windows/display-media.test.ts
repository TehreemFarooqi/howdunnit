import { describe, expect, it, vi } from 'vitest';
import { installDisplayMediaHandler, type DisplayMediaDeps } from '../../../src/main/windows/display-media';

const SCREEN = { id: 'screen:0:0', name: 'Screen 1' };
const OVERLAY = 5;

function setup(over: Partial<DisplayMediaDeps> = {}) {
  let handler!: (request: { frame?: { parent: unknown | null } | null }, cb: (s: unknown) => void) => void;
  const ses = { setDisplayMediaRequestHandler: vi.fn((h: typeof handler, _options?: unknown) => (handler = h)) };
  const deps: DisplayMediaDeps = {
    allowed: (id) => id === OVERLAY,
    trusted: () => true,
    ownerOf: () => OVERLAY,
    screen: async () => SCREEN,
    ...over,
  };
  installDisplayMediaHandler(ses as never, deps);
  const run = (frame: { parent: unknown | null } | null | undefined = { parent: null }) =>
    new Promise<unknown>((resolve) => handler({ frame }, resolve));
  /** Like run(), but with the caller's own callback (for a callback that throws). */
  const runWith = (cb: (s: unknown) => void) => handler({ frame: { parent: null } }, cb);
  return { ses, run, runWith };
}

describe('display media handler', () => {
  it('gives the screen as the video source and loopback audio, and nothing else', async () => {
    const { run } = setup();
    expect(await run()).toEqual({ video: SCREEN, audio: 'loopback' });
  });

  it('asks Electron not to show the system picker', () => {
    const { ses } = setup();
    expect(ses.setDisplayMediaRequestHandler.mock.calls[0][1]).toEqual({ useSystemPicker: false });
  });

  // A refusal is `null`: Electron 45 throws on `{}` when a video stream was requested ("Video was requested, but no video
  // stream was provided") and the page then sees an AbortError either way, but `null` refuses cleanly.
  it('refuses a request from another window, a subframe or no frame', async () => {
    expect(await setup({ allowed: () => false }).run()).toBeNull();
    expect(await setup().run({ parent: {} })).toBeNull();
    expect(await setup().run(null)).toBeNull(); // no frame at all (undefined would fall back to the default main frame)
    expect(await setup({ ownerOf: () => OVERLAY + 1 }).run()).toBeNull();
  });

  it('refuses a frame whose page is not one of ours, even when the gate allows its webContents', async () => {
    expect(await setup({ trusted: () => false }).run()).toBeNull();
  });

  it('does not look up the screen when the request is refused before the await', async () => {
    for (const over of [{ allowed: () => false }, { trusted: () => false }, { ownerOf: () => OVERLAY + 1 }]) {
      const screen = vi.fn(async () => SCREEN);
      expect(await setup({ ...over, screen }).run()).toBeNull();
      expect(screen).not.toHaveBeenCalled();
    }
    const screen = vi.fn(async () => SCREEN);
    expect(await setup({ screen }).run({ parent: {} })).toBeNull();
    expect(screen).not.toHaveBeenCalled();
  });

  it('refuses when the meeting stopped while the screen was being looked up', async () => {
    let open = true;
    const { run } = setup({
      allowed: () => open,
      screen: async () => {
        open = false;
        return SCREEN;
      },
    });
    expect(await run()).toBeNull();
  });

  it('refuses when there is no screen, or the lookup fails', async () => {
    expect(await setup({ screen: async () => undefined }).run()).toBeNull();
    expect(
      await setup({
        screen: async () => {
          throw new Error('boom');
        },
      }).run(),
    ).toBeNull();
  });

  it('answers exactly once, even when Electron throws from the callback', async () => {
    const calls: unknown[] = [];
    const { runWith } = setup();
    runWith((s) => {
      calls.push(s);
      throw new TypeError('Video was requested, but no video stream was provided'); // what Electron does for a bad answer
    });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20)); // a second call would have landed by now
    expect(calls).toHaveLength(1);

    const denied: unknown[] = [];
    setup({ allowed: () => false }).runWith((s) => {
      denied.push(s);
      throw new Error('One-time callback was called more than once');
    });
    await vi.waitFor(() => expect(denied).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(denied).toEqual([null]);
  });
});
