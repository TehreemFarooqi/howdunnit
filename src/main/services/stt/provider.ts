import type { ListenReason } from '../../../shared/account-reasons';
import type { SourceName } from '../../../shared/audio';
import type { SttTurn, VerifyResult } from '../../../shared/types';

// An STT provider's main-process half: it checks its key and opens one live session. The key and the socket never
// leave main.

export interface SttHandlers {
  onTurn(turn: SttTurn): void;
  /** The service ended the session, or the connection failed. Not called after our own close(). */
  onClose(reason: 'closed' | 'error'): void;
  /** The account server refused to let this stream go on listening (account mode only). The stream is already closed. */
  onRefused?(reason: ListenReason): void;
}

/** A pass from the account server for one stream, and the account's tag. Main only; never sent to a page. */
export interface SttGrant {
  token: string;
  tag: string;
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
  /** Each open uses one of the account's passes of an hour. */
  readonly usesPasses?: boolean;
  /** Whether the service refuses the stored key. A socket that did not open does not say why; this asks. */
  keyRefused?(): Promise<boolean>;
  verify(): Promise<VerifyResult>;
  /** Resolves when the session is ready for audio; rejects (with a message that names no key) when it cannot be opened. `stream` says which source it is for. */
  open(handlers: SttHandlers, stream?: SourceName): Promise<SttSession>;
  /** Opens with a pass from the account server instead of a stored key. Only providers the account can pay for have it. */
  openWithGrant?(grant: SttGrant, handlers: SttHandlers): Promise<SttSession>;
}
