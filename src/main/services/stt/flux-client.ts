import { parseFluxMessage, type FluxMessage } from './flux';
import { FLUX_HOST } from './hosts';

export { FLUX_HOST };

// The Deepgram Flux socket. The address is fixed here: the host and the model are not settings, so no setting and no
// renderer can send audio (or the key) anywhere else. The key or pass travels in the Sec-WebSocket-Protocol header
// (`token, <key>` or `bearer, <pass>`), never in the URL. Nothing here logs, and no error carries the key, the pass, the address or the cause.

export const FLUX_MODEL = 'flux-general-en';
export const FLUX_SAMPLE_RATE = 16_000;
/**
 * Asks the service for its early end-of-turn signal (`eager_eot_threshold`). The service allows 0.3 to 0.9 and not above its end-of-turn
 * threshold, which we leave at its default of 0.7. The lowest signals soonest, and more often on a pause that is not the end of a turn.
 * Such a pause costs a question check; when the speaker goes on only after the check has found a question, it also costs an answer that is
 * started and dropped. Over 7 spoken test questions, 0.3 signalled 0.2 s sooner than 0.5 on average (0.08 to 0.40 s).
 */
export const FLUX_EAGER_EOT_THRESHOLD = 0.3;
export const MAX_BUFFERED_BYTES = 1_000_000;
export const OPEN_TIMEOUT_MS = 10_000;
const WS_OPEN = 1;

export function fluxUrl(): string {
  const q = new URLSearchParams({
    model: FLUX_MODEL,
    encoding: 'linear16',
    sample_rate: String(FLUX_SAMPLE_RATE),
    eager_eot_threshold: String(FLUX_EAGER_EOT_THRESHOLD),
    // Meeting audio holds other people's speech: Deepgram keeps it only as long as the request needs, never for model training.
    mip_opt_out: 'true',
  });
  return `wss://${FLUX_HOST}/v2/listen?${q.toString()}`;
}

/** How the socket proves itself: a permanent key the user set (`token`), or a short-lived pass from the account server (`bearer`). */
export interface FluxAuth {
  scheme: 'token' | 'bearer';
  secret: string;
}

/** The account's tag: plain characters only, so it can never change anything else in the address. */
export const FLUX_TAG = /^[A-Za-z0-9_-]{1,128}$/;

/** The fixed address, with the account's tag when it is plain. Anything else about the address stays fixed (`fluxUrl` takes no argument). */
export function taggedFluxUrl(tag: string | null): string {
  const base = fluxUrl();
  return tag !== null && FLUX_TAG.test(tag) ? `${base}&tag=${tag}` : base;
}

export interface WebSocketLike {
  binaryType: string;
  readyState: number;
  bufferedAmount: number;
  send(data: string | ArrayBuffer): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: (() => void) | null;
}

export type WebSocketCtor = new (url: string, protocols: string[]) => WebSocketLike;

export interface FluxHandlers {
  onMessage(m: Exclude<FluxMessage, { kind: 'connected' | 'ignored' | 'error' }>): void;
  onClose(reason: 'closed' | 'error'): void;
}

export class FluxClient {
  readonly #auth: FluxAuth; // an ECMAScript private field: it does not show in JSON.stringify or util.inspect
  readonly #Socket: WebSocketCtor;
  #ws: WebSocketLike | null = null;
  private ended = false;
  private started = false;
  private abortOpen: (() => void) | null = null;

  constructor(
    auth: string | FluxAuth,
    private readonly handlers: FluxHandlers,
    Socket: WebSocketCtor = globalThis.WebSocket as unknown as WebSocketCtor,
    private readonly openTimeoutMs: number = OPEN_TIMEOUT_MS,
    private readonly tag: string | null = null,
  ) {
    this.#auth = typeof auth === 'string' ? { scheme: 'token', secret: auth } : auth;
    this.#Socket = Socket;
  }

  /** Resolves when the socket opens. The handshake can take a couple of seconds (up to about 2.4 s seen). */
  open(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (this.started || this.ended) {
        reject(new Error('open-failed'));
        return;
      }
      this.started = true;
      let settled = false;
      const fail = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.abortOpen = null;
        this.shutdown();
        reject(new Error('open-failed'));
      };
      const timer = setTimeout(fail, this.openTimeoutMs);
      this.abortOpen = fail;
      let ws: WebSocketLike;
      try {
        // undici publishes request headers (including Sec-WebSocket-Protocol with the key or pass) on the diagnostics_channel
        // 'undici:client:sendHeaders': never subscribe to it in main without redaction.
        ws = new this.#Socket(taggedFluxUrl(this.tag), [this.#auth.scheme, this.#auth.secret]);
      } catch {
        fail();
        return;
      }
      ws.binaryType = 'arraybuffer';
      this.#ws = ws;
      // Open means the upgrade succeeded, which means the key was accepted; audio may flow from here. The service's own
      // `Connected` message is not waited for (audio sent from `open` is accepted), and is ignored when it arrives.
      ws.onopen = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.abortOpen = null;
        resolve();
      };
      // Text frames arrive as strings and go to the parser; binary frames (ArrayBuffer) are ignored by the parser.
      ws.onmessage = (ev) => {
        const m = parseFluxMessage(ev.data);
        if (!settled) {
          if (m.kind === 'error') fail();
          return;
        }
        if (this.ended) return;
        if (m.kind === 'error') this.end('error');
        else if (m.kind === 'turn' || m.kind === 'warning') this.handlers.onMessage(m);
      };
      ws.onerror = () => (settled ? this.end('error') : fail());
      ws.onclose = () => (settled ? this.end('closed') : fail());
    });
  }

  /** False when the socket is not open or too much audio is already queued; the frame is dropped, not buffered. */
  sendAudio(frame: ArrayBuffer): boolean {
    const ws = this.#ws;
    if (!ws || this.ended || ws.readyState !== WS_OPEN || ws.bufferedAmount > MAX_BUFFERED_BYTES) return false;
    try {
      ws.send(frame);
      return true;
    } catch {
      return false;
    }
  }

  /** Our own close: CloseStream, then the socket. Does not call onClose. */
  close(): void {
    if (this.ended) return;
    this.ended = true;
    const ws = this.#ws;
    if (ws && ws.readyState === WS_OPEN) {
      try {
        ws.send(JSON.stringify({ type: 'CloseStream' }));
      } catch {
        // closing anyway
      }
    }
    this.shutdown();
    this.abortOpen?.(); // a pending open() rejects now and its timer is cleared
  }

  private end(reason: 'closed' | 'error'): void {
    if (this.ended) return;
    this.ended = true;
    this.shutdown();
    this.handlers.onClose(reason);
  }

  private shutdown(): void {
    const ws = this.#ws;
    this.#ws = null;
    if (!ws) return;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    try {
      ws.close();
    } catch {
      // already closed
    }
  }
}
