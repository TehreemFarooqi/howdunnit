import { AUDIO_SAMPLE_RATE, PCM_WORKLET_NAME } from '../../shared/audio';
import workletUrl from './pcm-worklet.ts?worker&url';
import type { AudioOnlyStream } from './audio-capture';

/** Where the audio comes from: the loopback stream, or (end-to-end tests only) a generated tone or silence. */
export type PcmSource = { kind: 'stream'; stream: AudioOnlyStream } | { kind: 'tone' } | { kind: 'silence' };

export interface PcmCapture {
  stop(): void;
}

/**
 * source -> PCM worklet -> frames. The context runs at 16 kHz, so Chromium resamples the source before the worklet
 * (no hand-written filter). The worklet's output goes to a muted gain node so the browser keeps pulling audio. On
 * failure the context is closed and the error rethrown; a `stream` source's tracks stay the caller's to stop.
 */
export async function startPcmCapture(source: PcmSource, onFrame: (frame: ArrayBuffer) => void): Promise<PcmCapture> {
  const ctx = new AudioContext({ sampleRate: AUDIO_SAMPLE_RATE });
  try {
    if (ctx.sampleRate !== AUDIO_SAMPLE_RATE) throw new Error('bad-sample-rate'); // frames would not be the declared format
    await ctx.audioWorklet.addModule(workletUrl);
    await ctx.resume();
    const node = new AudioWorkletNode(ctx, PCM_WORKLET_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
    node.port.onmessage = (e: MessageEvent<unknown>) => {
      if (e.data instanceof ArrayBuffer) onFrame(e.data);
    };
    const mute = ctx.createGain();
    mute.gain.value = 0;
    node.connect(mute);
    mute.connect(ctx.destination);

    let upstream: AudioNode;
    let osc: OscillatorNode | null = null;
    if (source.kind === 'stream') {
      upstream = ctx.createMediaStreamSource(source.stream);
    } else {
      osc = ctx.createOscillator();
      osc.frequency.value = 440;
      const level = ctx.createGain();
      level.gain.value = source.kind === 'tone' ? 0.5 : 0;
      osc.connect(level);
      upstream = level;
      osc.start();
    }
    upstream.connect(node);

    return {
      stop() {
        // The tracks are stopped and the context closed even if a disconnect throws: the system-audio track must not stay live.
        try {
          node.port.onmessage = null;
          try {
            osc?.stop();
          } catch {
            // already stopped
          }
          upstream.disconnect();
          node.disconnect();
          mute.disconnect();
        } finally {
          if (source.kind === 'stream') for (const t of source.stream.getTracks()) t.stop();
          ctx.close().catch(() => {});
        }
      },
    };
  } catch (err) {
    ctx.close().catch(() => {});
    throw err;
  }
}
