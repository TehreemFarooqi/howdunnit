import {
  AUDIO_TEST_MS,
  MSG_AUDIO_TEST_MEETING,
  MSG_AUDIO_TEST_NO_REPLY,
  MSG_AUDIO_TEST_WINDOW,
} from '../../shared/constants';
import type { AudioTestEndReason, AudioTestReply, AudioTestReport, AudioTestStatus } from '../../shared/types';

// The audio test: a hidden, short-lived window of ours opens the microphone and the PC's audio, measures their level and reports it to
// main, so capture is known to work before a meeting starts. Main creates the window for a test and destroys it when the test ends;
// destroying it is what stops the capture. The main window is never given capture. No Electron here, so the rules are tested directly.

export interface AudioTestOptions {
  microphone: boolean;
  micDeviceId: string | null;
}

export interface AudioTestDeps {
  /** The main window's web contents id now, or null when there is none. */
  mainId(): number | null;
  /** A meeting is starting or running, or a bar exists. */
  meetingBusy(): boolean;
  now(): number;
  /** Makes the hidden window for one test and returns its web contents id. Throws when it cannot. */
  open(options: AudioTestOptions): number;
  /** Destroys the hidden window made by `open`. Safe to call for a window that is already gone. */
  destroy(): void;
  /** Pushes a message to the main window. */
  notify(status: AudioTestStatus): void;
}

/** No report is passed on sooner than this after the one before, whatever it carries (a faster one is held, and the latest held one goes on when the floor allows). */
export const MIN_REPORT_GAP_MS = 90;

export class AudioTestGate {
  private open: { windowId: number; testId: number; timer: ReturnType<typeof setTimeout> } | null = null;
  private lastTestId = 0;
  private last: { at: number; micError: boolean; pcError: boolean; micFellBack: boolean } | null = null;
  /** The latest report that came inside the floor, always passed on by flush once the floor allows, so neither a flag nor a level is lost. */
  private held: AudioTestReport | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: AudioTestDeps) {}

  /** Starts a test for this sender if it is the main window and no meeting is starting or running. A second start ends the first and begins again. */
  start(senderId: number, options: AudioTestOptions): AudioTestReply {
    this.finish();
    if (this.deps.meetingBusy()) return { granted: false, reason: 'meeting', message: MSG_AUDIO_TEST_MEETING };
    if (this.deps.mainId() !== senderId) return { granted: false, reason: 'window', message: MSG_AUDIO_TEST_WINDOW };
    const testId = ++this.lastTestId;
    let windowId: number;
    try {
      windowId = this.deps.open(options);
    } catch {
      this.deps.destroy();
      return { granted: false, reason: 'failed', message: MSG_AUDIO_TEST_NO_REPLY };
    }
    this.open = { windowId, testId, timer: setTimeout(() => this.end('timeout'), AUDIO_TEST_MS) };
    this.last = null;
    return { granted: true, testId, endsAt: this.deps.now() + AUDIO_TEST_MS };
  }

  /** The page asked to end it. The window is destroyed; nobody is told. */
  stop(): void {
    this.finish();
  }

  /** Main ends it: the timer, a meeting, a navigation, a crash or a close. The window is destroyed and the main window is told. */
  end(reason: AudioTestEndReason): void {
    const open = this.open;
    if (!open) return;
    this.finish();
    this.deps.notify({ running: false, testId: open.testId, reason });
  }

  /** Whether this web contents may capture now: only the hidden test window, and only while it exists. */
  allowed(webContentsId: number | null): boolean {
    return this.open !== null && webContentsId !== null && webContentsId === this.open.windowId;
  }

  /** The test window's web contents id, or null when no test runs. Used to tell the test window from the others. */
  windowId(): number | null {
    return this.open?.windowId ?? null;
  }

  /**
   * The hidden window reports. Only its own reports are passed on, and none sooner than the floor after the one before: a faster one is held,
   * and the latest held report goes on when the floor allows, so about ten a second at most.
   * Returns whether this report was passed on now.
   */
  report(senderId: number, report: AudioTestReport): boolean {
    const open = this.open;
    if (!open || senderId !== open.windowId) return false;
    const now = this.deps.now();
    if (this.last && now - this.last.at < MIN_REPORT_GAP_MS) {
      this.hold(report, MIN_REPORT_GAP_MS - (now - this.last.at));
      return false;
    }
    this.pass(open.testId, report, now);
    return true;
  }

  private hold(report: AudioTestReport, wait: number): void {
    this.held = report;
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(
      () => {
        this.flushTimer = null;
        const held = this.held;
        this.held = null;
        if (!held || !this.open) return;
        // A held report is always passed on once the floor allows, so neither a flag nor a level is lost.
        this.pass(this.open.testId, held, this.deps.now());
      },
      Math.max(0, wait),
    );
  }

  private pass(testId: number, report: AudioTestReport, now: number): void {
    this.last = {
      at: now,
      micError: report.micError,
      pcError: report.pcError,
      micFellBack: report.micFellBack === true,
    };
    this.deps.notify({ running: true, testId, ...report });
  }
  private finish(): void {
    if (!this.open) return;
    clearTimeout(this.open.timer);
    this.open = null;
    this.last = null;
    this.held = null;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.deps.destroy();
  }
}

const NOBODY: AudioTestDeps = {
  mainId: () => null,
  meetingBusy: () => true,
  now: () => Date.now(),
  open: () => {
    throw new Error('no windows');
  },
  destroy: () => undefined,
  notify: () => undefined,
};
let current = new AudioTestGate(NOBODY);

/** Sets up the one gate of the app with the real windows. Called once, at start. */
export function configureAudioTest(deps: AudioTestDeps): AudioTestGate {
  current = new AudioTestGate(deps);
  return current;
}

/** The app's gate. Until it is set up it allows nothing. */
export function audioTest(): AudioTestGate {
  return current;
}

/** The one gate the permission handlers and the display-media handler ask: the bar while a meeting listens, or the hidden test window while it exists. */
export function captureGate(
  meeting: { allowed(id: number | null): boolean },
  test: { allowed(id: number | null): boolean },
): { allowed(id: number | null): boolean } {
  return { allowed: (id) => meeting.allowed(id) || test.allowed(id) };
}
