import type { AudioSourceTag, SourceName } from '../../../shared/audio';
import type { MeetingStatus, Speaker, SttTurn } from '../../../shared/types';
import { ListenRefusal, type ListenReason } from '../../../shared/account-reasons';
import { closeQuietly } from './meeting-steps';
import type { SttHandlers, SttProvider, SttSession } from '../stt/provider';

/** What the streams need from the meeting they belong to. */
export interface AudioHost {
  /** This meeting is still the current one, starting or listening. */
  current(): boolean;
  /** This meeting is the current one and listening. */
  listening(): boolean;
  /** A turn from a current stream, its number already moved past the numbers used before in this meeting. */
  heard(turn: SttTurn, speaker: Speaker): void;
  /** A stream is being closed on purpose: a turn of that side still open is ended where it stands, and nothing is judged from it. */
  cut(speaker: Speaker): void;
  /** What the bar is shown about the sources changed. */
  changed(): void;
  /** The current PC stream closed by itself: the speech service is gone. */
  disconnected(): void;
  /** The PC stream could not be opened again: the speech service cannot be reached. */
  unreachable(): void;
  /** The account server refused to let a stream listen: the meeting ends with the sentence for this code. */
  refused(reason: ListenReason): void;
}

const speakerOf = (source: SourceName): Speaker => (source === 'pc' ? 'others' : 'you');

/** The two speech streams of one meeting, the PC audio's and the microphone's, and the bar's two switches over them. */
export class AudioSources {
  /** The provider of this meeting, kept so a stream that was closed on purpose can be opened again. */
  private provider: SttProvider | null = null;
  private session: SttSession | null = null;
  /** The second session, for the microphone. Null when it is off or has dropped; the meeting then goes on with PC audio. */
  private micSession: SttSession | null = null;
  /** The two switches of the bar. The microphone's starts as the agreement had it and can be switched on or off at any time while listening. */
  private pcOn = true;
  private micOn: boolean;
  /** The source cannot be heard: its capture failed, or its stream dropped or could not be opened. Pressing the source on again tries once more. */
  private pcUnavailable = false;
  private micUnavailable = false;
  /**
   * Names the stream a source has now. A stream we close on purpose (a switch, a capture failure) bumps it, so a late close, turn or
   * open result from that stream is stale and is never taken for the speech service failing.
   */
  private readonly epoch: Record<SourceName, number> = { pc: 0, mic: 0 };
  /** The epoch of a stream that is still opening, per source. */
  private readonly opening: Record<SourceName, number | null> = { pc: null, mic: null };
  /** The epoch of a microphone stream that closed while the meeting was still starting; keep() consumes it. */
  private micClosedAtStart: number | null = null;
  /** A reopened stream counts its turns from 0 again: its numbers are moved up past the ones already used, so a new turn never replaces an old one. */
  private readonly turnBase: Record<Speaker, number> = { others: 0, you: 0 };
  private readonly lastIndex: Record<Speaker, number> = { others: -1, you: -1 };

  constructor(
    private readonly host: AudioHost,
    /** The microphone's starting value, from the agreement. */
    private readonly startMic: boolean,
  ) {
    this.micOn = startMic;
  }

  /** Opens both streams at once at the start; the microphone's only when it starts on. Null for one that did not open. */
  async openAtStart(
    provider: SttProvider,
  ): Promise<{ pc: SttSession | null; mic: SttSession | null; refused: ListenReason | null }> {
    this.provider = provider;
    // Both sessions open at once with the same key; the microphone one is optional.
    const [pc, mic] = await Promise.allSettled([
      provider.open(this.handlersFor('pc', ++this.epoch.pc), 'pc'),
      this.startMic
        ? provider.open(this.handlersFor('mic', ++this.epoch.mic), 'mic')
        : Promise.reject(new Error('microphone off')),
    ]);
    const refused = pc.status === 'rejected' && pc.reason instanceof ListenRefusal ? pc.reason.reason : null;
    return {
      pc: pc.status === 'fulfilled' ? pc.value : null,
      mic: mic.status === 'fulfilled' ? mic.value : null,
      refused,
    };
  }

  /** The start went through: these are the meeting's streams. A microphone that did not open is unavailable; a PC capture that failed while starting stays closed. */
  keep(pc: SttSession, mic: SttSession | null): void {
    // A microphone stream that closed while the start was still going has no speech left in it: it is not adopted as the meeting's.
    const dropped = this.micClosedAtStart !== null && this.micClosedAtStart === this.epoch.mic;
    this.micClosedAtStart = null;
    if (dropped && mic) closeQuietly(mic);
    this.session = pc;
    this.micSession = dropped ? null : mic;
    this.micUnavailable = this.micOn && !this.micSession;
    // The page could not capture the PC's audio while the meeting was still starting: its stream stays closed.
    if (this.pcUnavailable) this.closeSource('pc');
  }

  /**
   * The bar's switch. Off closes that source's speech stream on purpose and drops its frames; on opens a stream (and clears
   * "unavailable", so a source that failed gets another try), also for a microphone that was off when the meeting started.
   */
  setOn(source: SourceName, on: boolean): boolean {
    if (source === 'pc') this.pcOn = on;
    else this.micOn = on;
    // Off and on both start from "not unavailable": a source that is off has nothing to fail, and one pressed on gets a clean try.
    if (source === 'pc') this.pcUnavailable = false;
    else this.micUnavailable = false;
    if (on) this.openSource(source);
    else this.closeSource(source);
    this.host.changed();
    return true;
  }

  /** The page could not capture the PC's audio. */
  captureFailed(): void {
    if (!this.pcOn) return; // switched off by the user: there is nothing to capture, so nothing failed
    this.pcUnavailable = true;
    if (!this.host.listening()) return; // a start still opening finishes without this stream, see keep()
    this.closeSource('pc');
    this.host.changed();
  }

  /**
   * One PCM frame. PC frames go to the first session, microphone frames to the second. A frame of a source that is off or unavailable
   * is accepted and dropped here.
   */
  send(frame: ArrayBuffer, tag: AudioSourceTag): boolean {
    const session = tag === 'you' ? this.micSession : this.session;
    const on = tag === 'you' ? this.micOn : this.pcOn;
    return on && session ? session.sendAudio(frame) : true;
  }

  /** The live value of the microphone while a meeting is on: what the start asked for while starting, then whether its session is open. */
  facts(starting: boolean): Pick<MeetingStatus, 'microphone' | 'pcOn' | 'pcUnavailable' | 'micOn' | 'micUnavailable'> {
    return {
      microphone: starting ? this.startMic : this.micSession !== null,
      pcOn: this.pcOn,
      pcUnavailable: this.pcUnavailable,
      micOn: this.micOn,
      micUnavailable: this.micOn && this.micUnavailable,
    };
  }

  /** Why the bar shows a notice now, the PC audio first. A source that is off has nothing to report. */
  noticeCodes(): Array<'pc-unavailable' | 'mic-unavailable'> {
    const codes: Array<'pc-unavailable' | 'mic-unavailable'> = [];
    if (this.pcOn && this.pcUnavailable) codes.push('pc-unavailable');
    if (this.micOn && this.micUnavailable) codes.push('mic-unavailable');
    return codes;
  }

  /** At the end: both streams closed, each on its own. */
  closeAll(): void {
    if (this.session) closeQuietly(this.session);
    if (this.micSession) closeQuietly(this.micSession);
  }

  /** What a speech stream reports. Anything from a stream that is no longer this source's current one is stale and ignored. */
  private handlersFor(source: SourceName, epoch: number): SttHandlers {
    const speaker = speakerOf(source);
    return {
      onTurn: (t) => {
        if (epoch !== this.epoch[source]) return;
        const turnIndex = t.turnIndex + this.turnBase[speaker];
        this.lastIndex[speaker] = Math.max(this.lastIndex[speaker], turnIndex);
        this.host.heard({ ...t, turnIndex }, speaker);
      },
      onRefused: (reason) => {
        if (epoch !== this.epoch[source] || !this.host.current()) return;
        this.host.refused(reason);
      },
      onClose: () => (source === 'pc' ? this.onPcClose(epoch) : this.onMicClose(epoch)),
    };
  }

  /** Closes a source's stream on purpose. It does not report back as a close, whatever it does afterwards, and the numbers of a stream opened later go on from here. */
  private closeSource(source: SourceName, closeIt = true): void {
    this.epoch[source]++;
    this.opening[source] = null;
    const speaker = speakerOf(source);
    this.turnBase[speaker] = this.lastIndex[speaker] + 1;
    // The old stream's closing end-of-turn is dropped with its epoch, so a turn open now would stay open for good: the host ends it where
    // it stands and does nothing else with it.
    this.host.cut(speaker);
    const session = source === 'pc' ? this.session : this.micSession;
    if (source === 'pc') this.session = null;
    else this.micSession = null;
    if (session && closeIt) closeQuietly(session);
  }

  /**
   * Opens a stream again for a source that is wanted and has none. Reopening is how a source that was off or failed comes back: the
   * service documents no keep-alive for this endpoint, so a stream with no audio is closed, not kept. A result that arrives after the
   * source was switched off again, or the meeting ended, is closed at once.
   */
  private openSource(source: SourceName): void {
    const provider = this.provider;
    if (!provider || !this.host.listening()) return;
    if ((source === 'pc' ? this.session : this.micSession) !== null) return;
    if (this.opening[source] !== null && this.opening[source] === this.epoch[source]) return; // already on its way
    const epoch = ++this.epoch[source];
    this.opening[source] = epoch;
    const current = (): boolean => this.host.listening() && epoch === this.epoch[source];
    void provider.open(this.handlersFor(source, epoch), source).then(
      (session) => {
        if (!current()) return closeQuietly(session);
        this.opening[source] = null;
        if (source === 'pc') this.session = session;
        else this.micSession = session;
        this.host.changed();
      },
      (err: unknown) => {
        if (!current()) return;
        this.opening[source] = null;
        // A refusal from the account server ends the meeting with its own sentence, except a microphone refused for too many passes,
        // which is optional like any microphone that cannot be had.
        if (err instanceof ListenRefusal && !(source === 'mic' && err.reason === 'rate_limited'))
          return this.host.refused(err.reason);
        // The PC stream cannot be had: that is the speech service not being reachable, and it ends the meeting. The microphone is optional.
        if (source === 'pc') return this.host.unreachable();
        this.micUnavailable = true;
        this.host.changed();
      },
    );
  }

  /** The PC stream closed. There is no state check: a close while the meeting is still starting ends the start too. */
  private onPcClose(epoch: number): void {
    if (!this.host.current() || epoch !== this.epoch.pc) return;
    this.host.disconnected();
  }

  /** The microphone session ended or failed. The meeting stays up on PC audio. */
  private onMicClose(epoch: number): void {
    if (epoch !== this.epoch.mic) return;
    if (!this.host.listening()) {
      // The meeting is still starting and has no microphone session to drop yet: keep() reads this and does not adopt the closed stream.
      if (this.host.current()) this.micClosedAtStart = epoch;
      return;
    }
    this.closeSource('mic', false);
    this.micUnavailable = true;
    this.host.changed();
  }
}
