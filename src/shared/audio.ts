// The one audio format that crosses IPC and goes to the speech service. No imports (the preload and the audio
// worklet import this file).

/** Little-endian signed 16-bit PCM, mono, 16 000 Hz. */
export const AUDIO_FORMAT = 'pcm_s16le_16000_mono' as const;
export const AUDIO_SAMPLE_RATE = 16_000;
/** 80 ms, the chunk size Deepgram recommends for Flux. */
export const AUDIO_FRAME_SAMPLES = 1_280;
export const AUDIO_FRAME_BYTES = AUDIO_FRAME_SAMPLES * 2;
/** The largest frame the channel accepts: 200 ms. */
export const MAX_AUDIO_FRAME_BYTES = 6_400;
/** Who a frame is from: 'others' is the PC's loopback audio, 'you' is the microphone. */
export type AudioSourceTag = 'others' | 'you';
export const AUDIO_SOURCE_TAGS = ['others', 'you'] as const satisfies readonly AudioSourceTag[];
/** Shown when the microphone cannot be used. Never fatal: the meeting goes on. It says nothing about what else is heard. */
export const MIC_UNAVAILABLE_NOTICE = 'Microphone unavailable.';
/** Shown when the PC's audio cannot be captured. Never fatal: the meeting goes on with what still works. */
export const PC_UNAVAILABLE_NOTICE = 'PC audio could not be captured. Typed questions still work.';
/** Why a transcript carries a notice. The bar decides by this code and shows the sentence; it never compares the sentence. */
export type MeetingNoticeCode = 'pc-unavailable' | 'mic-unavailable';
/** The two sources a meeting can switch off and on: the PC's audio and the microphone. */
export type SourceName = 'pc' | 'mic';
export const SOURCE_NAMES = ['pc', 'mic'] as const satisfies readonly SourceName[];
export const PCM_WORKLET_NAME = 'howdunnit-pcm';

/** A real ArrayBuffer (not shared, not a view) holding a whole number of samples, 2 to MAX_AUDIO_FRAME_BYTES bytes. */
export function isAudioFrame(x: unknown): x is ArrayBuffer {
  return (
    x instanceof ArrayBuffer &&
    Object.prototype.toString.call(x) === '[object ArrayBuffer]' &&
    x.byteLength >= 2 &&
    x.byteLength <= MAX_AUDIO_FRAME_BYTES &&
    x.byteLength % 2 === 0
  );
}
