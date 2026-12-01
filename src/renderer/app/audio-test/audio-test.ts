import { MSG_AUDIO_TEST_NO_REPLY } from '../../../shared/constants';
import type { AudioTestReply, AudioTestStatus } from '../../../shared/types';

// The audio check as the main window sees it. This page never opens audio: a hidden window that main makes and destroys does the
// listening, and what this page gets is a pushed status (a level of 0 to 3 per source, two error flags, device names). The page asks main
// to start and to stop, and draws what comes back. Nothing in the main window's page opens or lists audio devices.

export type TestSource = 'pc' | 'mic';
/** Why a source could not be opened. The words for it are written by the screen. */
export type SourceError = 'open-failed';

export interface SourceState {
  status: 'idle' | 'opening' | 'live' | 'failed';
  /** The meter, 0 to 3. */
  level: 0 | 1 | 2 | 3;
  /** A level above 0 was seen on this source during this test (or the last one, until a new one starts). */
  heard: boolean;
  error: SourceError | null;
}

export interface AudioTestState {
  phase: 'idle' | 'starting' | 'testing';
  pc: SourceState;
  mic: SourceState;
  /** The microphone asked for could not be opened, and the default one is open instead. */
  micFellBack: boolean;
  /** PC audio was not heard within CHIME_WAIT_MS of the start: the chime did not reach the capture, so the row asks for any sound. */
  pcChimeMissed: boolean;
  /** Main's sentence when it would not start a test. */
  refused: string | null;
  /** Main ended the test by itself: `timeout` is the only reason the screen says anything about. */
  endedBy: Extract<AudioTestStatus, { running: false }>['reason'] | null;
}

const quiet = (): SourceState => ({ status: 'idle', level: 0, heard: false, error: null });
export const initialAudioTest = (): AudioTestState => ({
  phase: 'idle',
  pc: quiet(),
  mic: quiet(),
  micFellBack: false,
  pcChimeMissed: false,
  refused: null,
  endedBy: null,
});

/** How long the check waits for the chime to be heard before it asks for any sound. The chime lasts under a second. */
export const CHIME_WAIT_MS = 3500;

export interface AudioTestApi {
  audioTest(on: boolean, microphone?: boolean, micDeviceId?: string | null): Promise<AudioTestReply | undefined>;
  onAudioTestStatus(cb: (e: AudioTestStatus) => void): () => void;
}

export interface StartOptions {
  microphone: boolean;
  /** The microphone to listen to, or null for Windows' default. */
  micDeviceId: string | null;
}

/** One audio check on one screen. */
export class AudioTest {
  state: AudioTestState = initialAudioTest();
  /** Bumped by every start, stop and end, so a reply that arrives for an older start is ignored. */
  private run = 0;
  /** The newest test this page knows of. A status of an older test is stale. */
  private knownId = 0;
  private readonly off: () => void;
  private chimeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly api: AudioTestApi,
    private readonly onChange: (state: AudioTestState) => void,
  ) {
    // The reply of a start and these events can reach the page in either order; each is handled on its own.
    this.off = api.onAudioTestStatus((e) => this.status(e));
  }

  private set(patch: Partial<AudioTestState>): void {
    this.state = { ...this.state, ...patch };
    this.onChange(this.state);
  }

  /** Asks main to start a test. A start while one runs restarts it (a different microphone, or the switch changed). */
  async start(options: StartOptions): Promise<void> {
    const mine = ++this.run;
    this.clearChimeTimer();
    const open: SourceState = { ...quiet(), status: 'opening' };
    this.set({
      ...initialAudioTest(),
      phase: 'starting',
      pc: open,
      mic: options.microphone ? open : quiet(),
    });
    let reply: AudioTestReply | undefined;
    try {
      reply = await this.api.audioTest(true, options.microphone, options.micDeviceId);
    } catch {
      reply = undefined;
    }
    if (mine !== this.run) return; // stopped, restarted or ended while main was answering
    if (!reply || !reply.granted) {
      this.set({
        ...initialAudioTest(),
        refused: reply && !reply.granted ? reply.message : MSG_AUDIO_TEST_NO_REPLY,
      });
      return;
    }
    this.knownId = Math.max(this.knownId, reply.testId);
    if (this.state.phase === 'starting') this.set({ phase: 'testing' });
    // The check plays its chime as soon as the PC's audio is open. A PC that does not let the app hear its own sound gets the plain request.
    this.chimeTimer = setTimeout(() => {
      this.chimeTimer = null;
      const { phase, pc } = this.state;
      if (phase === 'testing' && !pc.heard && pc.status !== 'failed') this.set({ pcChimeMissed: true });
    }, CHIME_WAIT_MS);
  }

  private clearChimeTimer(): void {
    if (this.chimeTimer) clearTimeout(this.chimeTimer);
    this.chimeTimer = null;
  }

  /** Asks main to end the test. What was heard stays on screen. */
  stop(): void {
    if (this.state.phase === 'idle') return;
    this.run++;
    this.rest({});
    void this.api.audioTest(false, false, null).catch(() => undefined);
  }

  /** The screen goes away: the test ends. */
  dispose(): void {
    this.off();
    this.clearChimeTimer();
    if (this.state.phase !== 'idle') {
      this.run++;
      void this.api.audioTest(false, false, null).catch(() => undefined);
    }
  }

  private rest(patch: Partial<AudioTestState>): void {
    this.clearChimeTimer();
    const settle = (s: SourceState): SourceState => ({
      status: s.status === 'failed' ? 'failed' : 'idle',
      level: 0,
      heard: s.heard,
      error: s.error,
    });
    this.set({ ...patch, phase: 'idle', pc: settle(this.state.pc), mic: settle(this.state.mic) });
  }

  private status(e: AudioTestStatus): void {
    if (this.state.phase === 'idle') return;
    // While a start is still waiting for its reply the id is not known yet: a status of an older test (an id this page has already seen) is stale.
    if (this.state.phase === 'starting' ? e.testId <= this.knownId : e.testId !== this.knownId) return;
    this.knownId = e.testId;
    if (!e.running) {
      this.run++;
      this.rest({ endedBy: e.reason });
      return;
    }
    const source = (open: boolean, level: 0 | 1 | 2 | 3 | null, error: boolean, was: SourceState): SourceState => {
      if (error) return { status: 'failed', level: 0, heard: was.heard, error: 'open-failed' };
      if (level === null) return was.status === 'idle' ? was : { ...was, status: open ? 'opening' : 'idle' };
      return { status: 'live', level, heard: was.heard || level >= 1, error: null };
    };
    this.set({
      phase: 'testing',
      pc: source(true, e.pc, e.pcError, this.state.pc),
      mic:
        this.state.mic.status === 'idle' && e.mic === null && !e.micError
          ? this.state.mic
          : source(true, e.mic, e.micError, this.state.mic),
      micFellBack: e.micFellBack === true,
    });
    // Nothing could be opened: there is nothing left to listen to, so the test window is not kept.
    const mic = this.state.mic.status;
    if (this.state.pc.status === 'failed' && mic !== 'live' && mic !== 'opening') this.stop();
  }
}
