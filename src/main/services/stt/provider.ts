import type { SttTurn, VerifyResult } from '../../../shared/types';

// An STT provider's main-process half: it checks its key and opens one live session. The key and the socket never
// leave main.

export interface SttHandlers {
  onTurn(turn: SttTurn): void;
  /** The service ended the session, or the connection failed. Not called after our own close(). */
  onClose(reason: 'closed' | 'error'): void;
}

export interface SttSession {
  /** False when the frame was not sent (not open, or too much already queued). */
  sendAudio(frame: ArrayBuffer): boolean;
  close(): void;
}

export interface SttProvider {
  readonly id: string;
  readonly displayName: string;
  /** The vendor as a sentence names it ("Add a Deepgram key first."); displayName is the row in the provider list. */
  readonly name: string;
  readonly needsApiKey: boolean;
  verify(): Promise<VerifyResult>;
  /** Resolves when the session is ready for audio; rejects (with a message that names no key) when it cannot be opened. */
  open(handlers: SttHandlers): Promise<SttSession>;
}
