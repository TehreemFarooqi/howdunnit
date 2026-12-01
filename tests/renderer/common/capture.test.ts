import { describe, expect, it, vi } from 'vitest';
import {
  LOOPBACK_AUDIO_CONSTRAINTS,
  MIC_AUDIO_CONSTRAINTS,
  openLoopback,
  openMicrophone,
  toAudioOnly,
} from '../../../src/renderer/common/audio-capture';

class FakeTrack {
  readyState: 'live' | 'ended' = 'live';
  constructor(public kind: 'audio' | 'video') {}
  stop(): void {
    this.readyState = 'ended';
  }
}
class FakeStream {
  constructor(public tracks: FakeTrack[]) {}
  getTracks = () => [...this.tracks];
  getVideoTracks = () => this.tracks.filter((t) => t.kind === 'video');
  getAudioTracks = () => this.tracks.filter((t) => t.kind === 'audio');
  removeTrack = (t: FakeTrack) => {
    this.tracks = this.tracks.filter((x) => x !== t);
  };
}
const asStream = (s: FakeStream): MediaStream => s as unknown as MediaStream;

describe('toAudioOnly', () => {
  it('stops and removes every video track and keeps the live audio track', () => {
    const video = [new FakeTrack('video'), new FakeTrack('video')];
    const audio = new FakeTrack('audio');
    const stream = new FakeStream([video[0], audio, video[1]]);
    const out = toAudioOnly(asStream(stream)) as unknown as FakeStream;
    expect(out.getVideoTracks()).toEqual([]);
    expect(video.map((t) => t.readyState)).toEqual(['ended', 'ended']);
    expect(out.getAudioTracks()).toEqual([audio]);
    expect(audio.readyState).toBe('live');
  });

  it('throws, and stops everything, when the stream has no audio track', () => {
    const video = new FakeTrack('video');
    const stream = new FakeStream([video]);
    expect(() => toAudioOnly(asStream(stream))).toThrow('no-loopback-audio');
    expect(video.readyState).toBe('ended');
  });

  it('throws, and stops everything, when a video track cannot be removed', () => {
    const video = new FakeTrack('video');
    const audio = new FakeTrack('audio');
    const stream = new FakeStream([video, audio]);
    stream.removeTrack = () => undefined; // a stream that refuses to let go
    expect(() => toAudioOnly(asStream(stream))).toThrow('no-loopback-audio');
    expect(audio.readyState).toBe('ended');
  });

  it('throws when the audio track is not live', () => {
    const audio = new FakeTrack('audio');
    audio.stop();
    expect(() => toAudioOnly(asStream(new FakeStream([audio])))).toThrow('no-loopback-audio');
  });
});

describe('openLoopback', () => {
  it('asks for the display with echo cancellation, noise suppression and auto gain off, then drops the video', async () => {
    const stream = new FakeStream([new FakeTrack('video'), new FakeTrack('audio')]);
    const getDisplayMedia = vi.fn(async () => asStream(stream));
    const out = (await openLoopback({ getDisplayMedia } as never)) as unknown as FakeStream;
    expect(getDisplayMedia).toHaveBeenCalledExactlyOnceWith({
      video: true,
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    expect(LOOPBACK_AUDIO_CONSTRAINTS).toEqual({
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    });
    expect(out.getVideoTracks()).toEqual([]);
    expect(out.getAudioTracks()).toHaveLength(1);
  });

  it('passes a refusal through', async () => {
    const getDisplayMedia = vi.fn(async () => {
      throw new DOMException('denied', 'NotAllowedError');
    });
    await expect(openLoopback({ getDisplayMedia } as never)).rejects.toThrow('denied');
  });
});

describe('openMicrophone', () => {
  it('asks for audio only, with echo cancellation, noise suppression and auto gain on', async () => {
    expect(MIC_AUDIO_CONSTRAINTS).toEqual({ echoCancellation: true, noiseSuppression: true, autoGainControl: true });
    const stream = new FakeStream([new FakeTrack('audio')]);
    const getUserMedia = vi.fn(async () => asStream(stream));
    expect(await openMicrophone({ getUserMedia } as unknown as MediaDevices)).toBe(asStream(stream));
    expect(getUserMedia).toHaveBeenCalledWith({ audio: MIC_AUDIO_CONSTRAINTS, video: false });
  });

  it('propagates a refusal', async () => {
    const getUserMedia = vi.fn(async () => {
      throw new DOMException('no', 'NotAllowedError');
    });
    await expect(openMicrophone({ getUserMedia } as unknown as MediaDevices)).rejects.toThrow('no');
  });
});
