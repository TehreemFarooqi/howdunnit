import { PCM_WORKLET_NAME } from '../../shared/audio';
import { PcmFramer } from './pcm';

// Runs in the audio rendering thread. lib.dom does not declare this scope, so the few names used are declared here
// (types only; they exist as globals at run time).
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor();
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;

class PcmProcessor extends AudioWorkletProcessor {
  private readonly framer = new PcmFramer((frame) => this.port.postMessage(frame, [frame]));

  constructor() {
    super();
    this.port.postMessage({ type: 'ready' });
  }

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0];
    if (input && input.length > 0) this.framer.push(input);
    return true;
  }
}

registerProcessor(PCM_WORKLET_NAME, PcmProcessor);
