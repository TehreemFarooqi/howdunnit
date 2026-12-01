// Loopback capture. Electron's display-media request must name a video source to get system audio, so a
// video track exists for a moment. It is stopped and removed here, before anything reads the stream, and the type of
// the result cannot be built any other way: pcm-capture.ts accepts only an AudioOnlyStream.

declare const audioOnly: unique symbol;
export type AudioOnlyStream = MediaStream & { readonly [audioOnly]: true };

/** The parts of the browser's media devices that capture needs: what the test window is given, and what a test of it replaces. */
export type CaptureMedia = Pick<MediaDevices, 'getUserMedia' | 'getDisplayMedia' | 'enumerateDevices'>;

/** The default processing clips loopback audio, so all three are off. */
export const LOOPBACK_AUDIO_CONSTRAINTS = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
} as const;

/** Stops and removes every video track. Throws, after stopping everything, if a video track remains or no live audio track is left. */
export function toAudioOnly(stream: MediaStream): AudioOnlyStream {
  for (const track of stream.getVideoTracks()) {
    track.stop();
    stream.removeTrack(track);
  }
  const audio = stream.getAudioTracks();
  if (stream.getVideoTracks().length > 0 || audio.length === 0 || audio.some((t) => t.readyState !== 'live')) {
    for (const track of stream.getTracks()) track.stop();
    throw new Error('no-loopback-audio');
  }
  return stream as AudioOnlyStream;
}

/** The microphone is the opposite case: it is a close, quiet source, so the browser's processing helps rather than clips. */
export const MIC_AUDIO_CONSTRAINTS = { echoCancellation: true, noiseSuppression: true, autoGainControl: true } as const;

/** Opens the default microphone, or the one with this id (and no other: a device that is gone is an error, not a quiet switch to another). */
export async function openMicrophone(md: Pick<MediaDevices, 'getUserMedia'>, deviceId?: string): Promise<MediaStream> {
  const audio = deviceId ? { ...MIC_AUDIO_CONSTRAINTS, deviceId: { exact: deviceId } } : MIC_AUDIO_CONSTRAINTS;
  return md.getUserMedia({ audio, video: false });
}

export async function openLoopback(md: Pick<MediaDevices, 'getDisplayMedia'>): Promise<AudioOnlyStream> {
  const stream = await md.getDisplayMedia({ video: true, audio: LOOPBACK_AUDIO_CONSTRAINTS });
  return toAudioOnly(stream);
}
