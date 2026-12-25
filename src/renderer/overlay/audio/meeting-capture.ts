import type { AudioSourceTag, SourceName } from '../../../shared/audio';
import type { CaptureSource } from '../../../shared/types';
import { matchMicrophone, type DeviceInfo, type SavedMicrophone } from '../../common/devices';
import { useOverlayStore } from '../store';
import { nextLevel, peakOf } from '../../common/level';
import { openLoopback, openMicrophone, toAudioOnly } from '../../common/audio-capture';
import { watchPcAudio, type PcTrackWatch } from '../../common/pc-track-watch';
import { startPcmCapture, type PcmCapture } from '../../common/pcm-capture';

/** What is running for one source: its worklets and its streams. `gen` is bumped by every start and stop of that source. */
interface Part {
  captures: PcmCapture[];
  streams: MediaStream[];
  /** Watches on system-audio tracks. Stopped before the tracks, so our own stop is not reported as a failure. */
  watches: PcTrackWatch[];
  gen: number;
}

const newPart = (): Part => ({ captures: [], streams: [], watches: [], gen: 0 });
const parts: Record<SourceName, Part> = { pc: newPart(), mic: newPart() };
/** Bumped by every `endCapture`, so `beginCapture` can tell the meeting was ended while its PC audio was starting. */
let generation = 0;

const stopTracks = (stream: MediaStream): void => {
  for (const track of stream.getTracks()) track.stop();
};

/** Stops every worklet and every track of one source, and makes anything of that source still starting stale. Rethrows the first failure after stopping all. */
function stopPart(part: Part): void {
  part.gen++;
  const { captures, streams, watches } = part;
  part.captures = []; // cleared first: a stop() that throws must not leave a dead capture to be stopped again
  part.streams = [];
  part.watches = [];
  let failure: unknown;
  let failed = false;
  const attempt = (fn: () => void): void => {
    try {
      fn();
    } catch (err) {
      if (!failed) failure = err;
      failed = true;
    }
  };
  for (const w of watches) attempt(() => w.stop()); // before the tracks: their `ended` is then our own stop
  for (const c of captures) attempt(() => c.stop());
  for (const s of streams) attempt(() => stopTracks(s));
  if (failed) throw failure;
}

/** Adds a capture to a source if that source's start is still the current one; otherwise it is stale and stopped. */
function adopt(part: Part, mine: number, c: PcmCapture, stream?: MediaStream): boolean {
  if (mine === part.gen) {
    part.captures.push(c);
    if (stream) part.streams.push(stream);
    return true;
  }
  c.stop(); // superseded while starting: this one is stale, whatever replaced it stays
  if (stream) stopTracks(stream);
  return false;
}

function frameSender(tag: AudioSourceTag): (frame: ArrayBuffer) => void {
  return (frame) => {
    // The meter follows the PC's audio only, and stays on this page: one small number in the store, no sample kept, nothing sent.
    if (tag === 'others') {
      const store = useOverlayStore.getState();
      store.setLevel(nextLevel(store.level, peakOf(frame)));
    }
    window.howdunnit.sendMeetingAudio(frame, tag);
  };
}

/** Opens the PC's audio (the real loopback, or an end-to-end source). Resolves true when it is running, false when it was superseded or the system-audio track died; rejects when it cannot be had. */
async function openPc(source: CaptureSource, onUnavailable?: () => void): Promise<boolean> {
  const part = parts.pc;
  const mine = ++part.gen;
  const send = frameSender('others');
  if (source !== 'loopback')
    return adopt(part, mine, await startPcmCapture({ kind: source === 'silent' ? 'silence' : 'tone' }, send));
  const stream = await openLoopback(navigator.mediaDevices);
  if (mine !== part.gen) {
    stopTracks(stream);
    return false;
  }
  let lost = false;
  let watch: PcTrackWatch | null = null;
  const lose = (): void => {
    if (lost) return;
    lost = true;
    if (mine !== part.gen) {
      watch?.stop();
      return;
    }
    try {
      stopPart(part); // disarms the watch first, so this stop is not reported again
    } catch {
      // the tracks are stopped even when one stop throws; the notice still goes out
    }
    onUnavailable?.();
  };
  // A stream from a test may have no getAudioTracks. Production always does. Missing means there is nothing to watch.
  const audio = stream.getAudioTracks?.()?.[0];
  if (audio && typeof audio.addEventListener === 'function') {
    watch = watchPcAudio(audio, lose);
    if (!lost) part.watches.push(watch);
  }
  const sendWatched = (frame: ArrayBuffer): void => {
    if (!lost) send(frame);
  };
  try {
    const capture = await startPcmCapture({ kind: 'stream', stream }, sendWatched);
    if (lost || mine !== part.gen) {
      watch?.stop();
      try {
        capture.stop();
      } catch {
        // already stopped, or stopping failed after the track was lost
      }
      stopTracks(stream);
      return false;
    }
    const ok = adopt(part, mine, capture, stream);
    if (!ok) watch?.stop();
    return ok;
  } catch (err) {
    watch?.stop();
    // The system-audio track is live until someone stops it, and nothing else holds a reference to it.
    if (!lost) stopTracks(stream);
    if (lost) return false; // the notice already went out; rejecting would report it twice
    throw err;
  }
}

const deviceIdOf = (stream: MediaStream): string | null =>
  stream.getAudioTracks?.()[0]?.getSettings?.().deviceId ?? null;

/**
 * Opens the microphone: the device with this id when given; else the default one, and then the saved one if Windows lists it. The saved
 * device can only be looked for once the page holds a microphone (before that Windows gives no names), so the default is opened first and
 * swapped for the saved one when that is a different device. A saved device that cannot be opened leaves the default one running.
 * Resolves true when it is running, false when it was superseded; rejects when no microphone can be had.
 */
async function openMic(opts: {
  deviceId?: string;
  saved?: SavedMicrophone | null;
  /** Called, once, when the microphone's track ends by itself (an unplugged device). Its capture is stopped by then. */
  onLost?: () => void;
}): Promise<boolean> {
  const part = parts.mic;
  const mine = ++part.gen;
  let mic: MediaStream | null = null;
  let lost = false;
  const lose = (): void => {
    if (lost || mine !== part.gen) return;
    lost = true;
    try {
      stopPart(part); // disarms the watch first
    } catch {
      // the tracks are stopped even when one stop throws; the report still goes out
    }
    useOverlayStore.getState().setMicDeviceId(null);
    opts.onLost?.();
  };
  try {
    mic = await openMicrophone(navigator.mediaDevices, opts.deviceId);
    if (mine !== part.gen) {
      stopTracks(mic);
      return false;
    }
    if (!opts.deviceId && opts.saved) mic = await preferSaved(mic, opts.saved);
    if (mine !== part.gen) {
      stopTracks(mic);
      return false;
    }
    // A stream from a test may have no track to watch; production always has one.
    const audio = mic.getAudioTracks?.()?.[0];
    if (audio && typeof audio.addEventListener === 'function') {
      const watch = watchPcAudio(audio, lose); // any audio track: the PC's and the microphone's end the same way
      if (lost) return false;
      part.watches.push(watch);
    }
    const ok = adopt(
      part,
      mine,
      await startPcmCapture({ kind: 'stream', stream: toAudioOnly(mic) }, frameSender('you')),
      mic,
    );
    if (ok) useOverlayStore.getState().setMicDeviceId(deviceIdOf(mic));
    return ok;
  } catch (err) {
    if (mic) stopTracks(mic);
    if (lost) return false; // already reported
    throw err;
  }
}

async function preferSaved(current: MediaStream, saved: SavedMicrophone): Promise<MediaStream> {
  try {
    const devices: DeviceInfo[] = await navigator.mediaDevices.enumerateDevices();
    const wanted = matchMicrophone(devices, saved);
    if (!wanted || wanted.deviceId === deviceIdOf(current)) return current;
    const next = await openMicrophone(navigator.mediaDevices, wanted.deviceId);
    stopTracks(current);
    return next;
  } catch {
    return current; // not listed any more, or not openable: the default microphone is used
  }
}

export interface BeginOptions {
  /** Open the microphone too. The meeting's own value. */
  microphone?: boolean;
  /** The microphone saved in the settings, read once at the start of the meeting. */
  micDevice?: SavedMicrophone | null;
  /** Called, once, if the microphone could not be opened or its track ended. The PC audio and the meeting go on. */
  onMicFailed?: () => void;
  /** Called when the system-audio track ends after it opened. The meeting goes on; typed questions still work. */
  onPcUnavailable?: () => void;
}

/**
 * Starts the audio for the source main chose. `loopback` is the real system audio (tagged 'others') and, unless
 * `microphone` is false, the microphone next to it (tagged 'you'). The other sources exist for end-to-end tests.
 * A failure of either leaves the other running; the PC audio's is rethrown and the microphone's is reported through `onMicFailed`.
 */
export async function beginCapture(source: CaptureSource, opts: BeginOptions = {}): Promise<void> {
  endCapture();
  const mine = generation;
  // The microphone's own generation, read before anything is awaited: a switch-off (`stopSource('mic')`) or a start of that source while the
  // PC audio is still opening moves it, and the microphone is then not this call's to open (`openMic` would otherwise start it again).
  const micGeneration = parts.mic.gen;
  let pcFailed = false;
  let pcError: unknown;
  try {
    await openPc(source, opts.onPcUnavailable);
  } catch (err) {
    pcFailed = true;
    pcError = err;
  }
  // The PC's audio could not be captured, and the meeting goes on: the microphone, when the meeting has it, is still opened. An End
  // during the worklet start must not open the microphone, and neither must a microphone switched off on the bar meanwhile.
  if (opts.microphone !== false && source === 'loopback' && mine === generation && micGeneration === parts.mic.gen) {
    try {
      await openMic({ saved: opts.micDevice ?? null, onLost: opts.onMicFailed });
    } catch {
      if (mine === generation) opts.onMicFailed?.();
    }
  }
  if (pcFailed) throw pcError;
}

/**
 * Starts one source again, for a control switched on or pressed after a failure: whatever of that source was running is stopped first.
 * Resolves true when it is running now, false when something replaced it meanwhile; rejects when it cannot be had.
 */
export async function startSource(
  name: SourceName,
  opts: {
    source?: CaptureSource;
    deviceId?: string;
    micDevice?: SavedMicrophone | null;
    onPcUnavailable?: () => void;
    onMicFailed?: () => void;
  } = {},
): Promise<boolean> {
  try {
    stopPart(parts[name]);
  } catch {
    // a stop that threw has still stopped the rest; the new start goes on
  }
  return name === 'pc'
    ? openPc(opts.source ?? 'loopback', opts.onPcUnavailable)
    : openMic({ deviceId: opts.deviceId, saved: opts.micDevice ?? null, onLost: opts.onMicFailed });
}

/** Stops one source's worklets and tracks (so nothing of it leaves the page and Windows' own indicator goes off). */
export function stopSource(name: SourceName): void {
  stopPart(parts[name]);
}

/** Stops every capture and every track of every stream, loopback and microphone alike. Rethrows the first failure after stopping all. */
export function endCapture(): void {
  generation++;
  let failure: unknown;
  let failed = false;
  for (const name of ['pc', 'mic'] as const) {
    try {
      stopPart(parts[name]);
    } catch (err) {
      if (!failed) failure = err;
      failed = true;
    }
  }
  if (failed) throw failure;
}
