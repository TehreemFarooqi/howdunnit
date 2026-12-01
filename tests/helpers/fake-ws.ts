// A stand-in for the WebSocket built into Node, driven by the test.
export class FakeWs {
  static instances: FakeWs[] = [];
  binaryType = 'blob';
  readyState = 0;
  bufferedAmount = 0;
  sent: unknown[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(
    public url: string,
    public protocols: string[],
  ) {
    FakeWs.instances.push(this);
  }

  send(data: unknown): void {
    this.sent.push(data);
  }

  /** Like undici: while CONNECTING, error then close fire at once; while OPEN, closing then close on a microtask. */
  close(): void {
    this.closed = true;
    if (this.readyState === 0) {
      this.readyState = 3;
      this.onerror?.();
      this.onclose?.();
    } else if (this.readyState === 1) {
      this.readyState = 2;
      queueMicrotask(() => {
        this.readyState = 3;
        this.onclose?.();
      });
    }
  }

  /** The socket opens (the client treats that as ready) and the service then says Connected, which the client ignores. */
  accept(): void {
    this.readyState = 1;
    this.onopen?.();
    this.serverSays({ type: 'Connected', request_id: 'r', sequence_id: 0 });
  }

  serverSays(obj: unknown): void {
    this.onmessage?.({ data: typeof obj === 'string' ? obj : JSON.stringify(obj) });
  }

  /** A binary frame, as the real socket delivers it with binaryType 'arraybuffer'. */
  serverSendsBinary(bytes: ArrayBuffer): void {
    this.onmessage?.({ data: bytes });
  }

  serverCloses(): void {
    this.readyState = 3;
    this.onclose?.();
  }

  /** The real socket always follows an error with a close. */
  serverErrors(): void {
    this.onerror?.();
    this.readyState = 3;
    this.onclose?.();
  }

  static reset(): void {
    FakeWs.instances = [];
  }
}
