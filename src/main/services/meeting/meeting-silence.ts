import { SLEPT_MS } from './meeting-audio';
import type { SourceName } from '../../../shared/audio';

// The main process's clock over a listening meeting: how long nothing has happened, and how long the meeting has been paused for it.

/** This long without speech or a question, and the sources that listen are switched off. */
export const SILENCE_PAUSE_MS = 15 * 60_000;
/** The same while the microphone does not listen: the person's own talking is then not heard. */
export const SILENCE_PAUSE_NO_MIC_MS = 30 * 60_000;
/** A meeting paused this long ends. */
export const PAUSE_END_MS = 60 * 60_000;
export const MSG_PAUSED_TOO_LONG = 'The meeting ended after listening had been paused for an hour.';
export const MSG_SLEPT = 'The meeting ended because the computer went to sleep.';
/** The clock is counted in these steps; a far longer step between two of them means the computer slept. */
const TICK_MS = 1_000;

export interface SilenceLimits {
  pauseAfterMs: number;
  pauseNoMicAfterMs: number;
  endAfterMs: number;
}

export interface SilenceHost {
  /** The sources that are switched on and can be heard. */
  listeningTo(): SourceName[];
  /** An answer is being written. */
  answering(): boolean;
  /** Switches those sources off, after this many minutes of quiet. */
  pause(minutes: number): void;
  /** The computer slept while a source listened or the meeting was paused. */
  slept(): void;
  /** The pause has lasted its whole time. */
  pausedTooLong(): void;
}

export class SilenceWatch {
  /** Counted in ticks, so that time the clock skips is not taken for quiet. */
  private quietMs = 0;
  /** Null while the meeting is not paused. */
  private pausedMs: number | null = null;
  private lastTick = Date.now();
  private readonly timer = setInterval(() => this.tick(), TICK_MS);

  constructor(
    private readonly host: SilenceHost,
    private readonly limits: SilenceLimits = {
      pauseAfterMs: SILENCE_PAUSE_MS,
      pauseNoMicAfterMs: SILENCE_PAUSE_NO_MIC_MS,
      endAfterMs: PAUSE_END_MS,
    },
  ) {}

  /** Speech, a question or a press on a source: the quiet starts anew, and in a pause its time does. */
  activity(): void {
    this.quietMs = 0;
    if (this.pausedMs !== null) this.pausedMs = 0;
  }

  /** A source was switched on: activity that also ends a pause. */
  resume(): void {
    this.pausedMs = null;
    this.activity();
  }

  /** Asked before a source is switched on: a computer that slept since the last tick ends the meeting instead. */
  askSlept(): void {
    if (this.sleptSinceTick(Date.now()) && this.sleepEnds(this.host.listeningTo())) this.host.slept();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  private sleptSinceTick(now: number): boolean {
    return now - this.lastTick > SLEPT_MS;
  }

  /** A sleep ends a meeting that is paused or has a source listening. */
  private sleepEnds(listening: SourceName[]): boolean {
    return this.pausedMs !== null || listening.length > 0;
  }

  private tick(): void {
    const now = Date.now();
    const slept = this.sleptSinceTick(now);
    this.lastTick = now;
    const sources = this.host.listeningTo();
    if (slept) {
      if (this.sleepEnds(sources)) this.host.slept();
    } else if (this.pausedMs !== null) {
      this.pausedMs += TICK_MS;
      if (this.pausedMs >= this.limits.endAfterMs && !this.host.answering()) this.host.pausedTooLong();
    } else {
      this.quietMs += TICK_MS;
      const mic = sources.includes('mic');
      const limit = mic ? this.limits.pauseAfterMs : this.limits.pauseNoMicAfterMs;
      if (sources.length === 0 || this.quietMs < limit) return;
      this.pausedMs = 0;
      this.host.pause((mic ? SILENCE_PAUSE_MS : SILENCE_PAUSE_NO_MIC_MS) / 60_000);
    }
  }
}
