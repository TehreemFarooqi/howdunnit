import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioTestGate, captureGate } from '../../../src/main/windows/audio-test';
import { installDisplayMediaHandler } from '../../../src/main/windows/display-media';
import { installPermissionPolicy } from '../../../src/main/windows/permissions';
import { INVOKE_ARGS, IPC, CHANNEL_AUDIENCE } from '../../../src/shared/ipc-contract';

// Who may capture while the audio test runs: only its hidden window's top frame, one of our own pages. The main window is never allowed. The
// bar's rule is the one it had (a listening meeting, the bar's own web contents).

const MAIN = 10;
const BAR = 20;
const TEST = 30;
const policy = { devOrigin: null, rendererDir: String.raw`C:\app\out\renderer` };
const APP_PAGE = 'file:///C:/app/out/renderer/app/index.html';
const TEST_PAGE = 'file:///C:/app/out/renderer/audio-test/index.html';
const BAR_PAGE = 'file:///C:/app/out/renderer/overlay/index.html';
const top = (url = TEST_PAGE) => ({ isMainFrame: true, requestingUrl: url, securityOrigin: 'file:///' });

function setup() {
  const state = { listening: false, busy: false };
  const test = new AudioTestGate({
    mainId: () => MAIN,
    meetingBusy: () => state.busy,
    now: () => 0,
    open: () => TEST,
    destroy: () => undefined,
    notify: () => undefined,
  });
  const gate = captureGate({ allowed: (id) => state.listening && id === BAR }, { allowed: (id) => test.allowed(id) });
  const ses = {
    request: null as null | ((wc: unknown, permission: string, cb: (ok: boolean) => void, details?: unknown) => void),
    check: null as null | ((wc: unknown, permission: string, origin?: string, details?: unknown) => boolean),
    setPermissionRequestHandler: vi.fn((fn) => void (ses.request = fn)),
    setPermissionCheckHandler: vi.fn((fn) => void (ses.check = fn)),
    setDevicePermissionHandler: vi.fn(),
  };
  installPermissionPolicy(ses as never, gate, policy);
  let display!: (request: { frame?: unknown }, cb: (s: unknown) => void) => void;
  const OURS = [APP_PAGE, TEST_PAGE, BAR_PAGE];
  installDisplayMediaHandler({ setDisplayMediaRequestHandler: (h: typeof display) => void (display = h) } as never, {
    allowed: gate.allowed,
    ownerOf: (frame) => (frame as { owner?: number } | null)?.owner ?? null,
    trusted: (frame) => OURS.includes((frame as { url?: string } | null)?.url ?? ''),
    screen: async () => ({ id: 'screen:0' }),
  });
  const ask = (wc: { id: number } | null, permission: string, details: unknown): boolean => {
    let granted: boolean | null = null;
    ses.request!(wc, permission, (ok) => (granted = ok), details);
    const checked = ses.check!(wc, permission, 'file:///', details);
    expect(granted).toBe(checked); // the request handler and the check handler never disagree
    return checked;
  };
  const screen = (frame: unknown) => new Promise<unknown>((resolve) => display({ frame }, resolve));
  return { state, test, ask, screen };
}

describe('who may capture while the audio test runs', () => {
  let s: ReturnType<typeof setup>;
  const audio = (wc: { id: number } | null, details: unknown = top()) =>
    s.ask(wc, 'media', { ...(details as object), mediaTypes: ['audio'] });
  beforeEach(() => {
    s = setup();
  });

  it('nobody, until a test starts', async () => {
    expect(audio({ id: TEST })).toBe(false);
    expect(s.ask({ id: TEST }, 'display-capture', top())).toBe(false);
    expect(await s.screen({ parent: null, url: TEST_PAGE, owner: TEST })).toBeNull();
  });

  it('the test window top frame gets the microphone and display capture while it exists', async () => {
    s.test.start(MAIN, { microphone: true, micDeviceId: null });
    expect(audio({ id: TEST })).toBe(true);
    expect(s.ask({ id: TEST }, 'media', { ...top(), mediaType: 'audio' })).toBe(true);
    expect(s.ask({ id: TEST }, 'display-capture', top())).toBe(true);
    expect(await s.screen({ parent: null, url: TEST_PAGE, owner: TEST })).toEqual({
      video: { id: 'screen:0' },
      audio: 'loopback',
    });
  });

  it('the main window is refused, for the microphone, display capture and the screen, while a test runs', async () => {
    s.test.start(MAIN, { microphone: true, micDeviceId: null });
    expect(audio({ id: MAIN }, top(APP_PAGE))).toBe(false);
    expect(s.ask({ id: MAIN }, 'display-capture', top(APP_PAGE))).toBe(false);
    expect(await s.screen({ parent: null, url: APP_PAGE, owner: MAIN })).toBeNull();
  });

  it('never the camera, a video request or any other permission, even for the test window', () => {
    s.test.start(MAIN, { microphone: true, micDeviceId: null });
    expect(s.ask({ id: TEST }, 'media', { ...top(), mediaTypes: ['video'] })).toBe(false);
    expect(s.ask({ id: TEST }, 'media', { ...top(), mediaTypes: ['audio', 'video'] })).toBe(false);
    for (const p of [
      'camera',
      'videoCapture',
      'notifications',
      'geolocation',
      'clipboard-read',
      'openExternal',
      'midi',
      'hid',
      'serial',
      'usb',
    ]) {
      expect(s.ask({ id: TEST }, p, top()), p).toBe(false);
    }
  });

  it('never a sub-frame, another window, a page that is not ours or no frame, with a test running', async () => {
    s.test.start(MAIN, { microphone: true, micDeviceId: null });
    for (const [wc, details] of [
      [{ id: TEST }, { ...top(), isMainFrame: false }],
      [{ id: TEST + 1 }, top()],
      [{ id: BAR }, top()], // the bar, with no meeting
      [null, top()],
      [{ id: TEST }, top('https://example.com/audio-test/index.html')],
      [{ id: TEST }, top('file:///C:/elsewhere/index.html')],
      [{ id: TEST }, { ...top(), securityOrigin: 'https://example.com' }],
      [{ id: TEST }, { isMainFrame: true }],
    ] as const) {
      expect(s.ask(wc as never, 'display-capture', details), JSON.stringify([wc, details])).toBe(false);
      expect(audio(wc as never, details), JSON.stringify([wc, details])).toBe(false);
    }
    expect(await s.screen({ parent: {}, url: TEST_PAGE, owner: TEST })).toBeNull(); // a sub-frame of the test window
    expect(await s.screen({ parent: null, url: 'https://example.com/', owner: TEST })).toBeNull();
    expect(await s.screen({ parent: null, url: TEST_PAGE, owner: TEST + 1 })).toBeNull();
    expect(await s.screen(null)).toBeNull();
  });

  it('stops at once when the test ends, on any exit', async () => {
    for (const end of [
      (g: AudioTestGate) => g.stop(),
      (g: AudioTestGate) => g.end('timeout'),
      (g: AudioTestGate) => g.end('navigation'),
      (g: AudioTestGate) => g.end('closed'),
    ]) {
      s = setup();
      s.test.start(MAIN, { microphone: true, micDeviceId: null });
      end(s.test);
      expect(audio({ id: TEST })).toBe(false);
      expect(await s.screen({ parent: null, url: TEST_PAGE, owner: TEST })).toBeNull();
    }
  });

  it('is not started while a meeting is starting or running', () => {
    s.state.busy = true;
    expect(s.test.start(MAIN, { microphone: true, micDeviceId: null }).granted).toBe(false);
    expect(audio({ id: TEST })).toBe(false);
  });

  it("leaves the bar's rule as it was: its own page, while a meeting listens, and not the main window", () => {
    expect(s.ask({ id: BAR }, 'display-capture', top(BAR_PAGE))).toBe(false); // no meeting
    s.state.listening = true;
    expect(s.ask({ id: BAR }, 'display-capture', top(BAR_PAGE))).toBe(true);
    expect(s.ask({ id: BAR }, 'media', { ...top(BAR_PAGE), mediaTypes: ['audio'] })).toBe(true);
    expect(s.ask({ id: MAIN }, 'display-capture', top(APP_PAGE))).toBe(false);
    expect(s.ask({ id: BAR }, 'camera', top(BAR_PAGE))).toBe(false);
  });
});

describe('the channels', () => {
  it('start and stop are for the main window only and take one strict object', () => {
    expect(CHANNEL_AUDIENCE[IPC.audioTest]).toBe('main');
    const schema = INVOKE_ARGS[IPC.audioTest];
    for (const ok of [
      { on: true, microphone: true },
      { on: true, microphone: false, micDeviceId: null },
      { on: true, microphone: true, micDeviceId: 'abc' },
      { on: false, microphone: false },
    ]) {
      expect(schema.safeParse([ok]).success, JSON.stringify(ok)).toBe(true);
    }
    for (const bad of [
      [],
      [true],
      [{}],
      [{ on: true }],
      [{ on: 'yes', microphone: true }],
      [{ on: true, microphone: true, extra: 1 }],
      [{ on: true, microphone: true, micDeviceId: '' }],
      [{ on: true, microphone: true, micDeviceId: 'x'.repeat(257) }],
      [{ on: true, microphone: true, micDeviceId: 5 }],
      [{ on: true, microphone: true }, 'x'],
      [null],
    ]) {
      expect(schema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('the report is for the test window only and holds levels, two flags and whether the microphone fell back', () => {
    expect(CHANNEL_AUDIENCE[IPC.audioTestReport]).toBe('test');
    const schema = INVOKE_ARGS[IPC.audioTestReport];
    const ok = { mic: 2, pc: null, micError: false, pcError: true };
    expect(schema.safeParse([ok]).success).toBe(true);
    expect(schema.safeParse([{ ...ok, micFellBack: true }]).success).toBe(true);
    expect(schema.safeParse([{ ...ok, devices: [{ id: 'a', label: 'Mic' }] }]).success).toBe(false); // the page no longer sends a list
    for (const bad of [
      [{ ...ok, mic: 4 }],
      [{ ...ok, mic: -1 }],
      [{ ...ok, mic: 1.5 }],
      [{ ...ok, pc: 'loud' }],
      [{ ...ok, micError: 1 }],
      [{ ...ok, samples: [1, 2] }],
      [{ ...ok, frame: new ArrayBuffer(8) }],
      [{ mic: 1, pc: 1, micError: false }],
      [ok, 'x'],
      [],
      [null],
    ]) {
      expect(schema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});
