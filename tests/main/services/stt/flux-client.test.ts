import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FLUX_HOST,
  FluxClient,
  MAX_BUFFERED_BYTES,
  fluxUrl,
  taggedFluxUrl,
  type FluxHandlers,
  type WebSocketCtor,
} from '../../../../src/main/services/stt/flux-client';
import { FakeWs } from '../../../helpers/fake-ws';

const KEY = ['dg', 'TESTKEY', '0123456789abcdef'].join('-'); // pieces: no key-shaped literal in source; fake, gitleaks:allow
const Socket = FakeWs as unknown as WebSocketCtor;
const turnMsg = { type: 'TurnInfo', event: 'Update', turn_index: 0, transcript: 'hello', end_of_turn_confidence: 0.1 };

function make() {
  const handlers = { onMessage: vi.fn(), onClose: vi.fn() } satisfies FluxHandlers;
  const client = new FluxClient(KEY, handlers, Socket, 1000);
  return { client, handlers };
}

beforeEach(() => FakeWs.reset());
afterEach(() => vi.useRealTimers());

describe('fluxUrl', () => {
  it('is a fixed address: the pinned host, the Flux model, raw 16 kHz PCM, no key', () => {
    const url = new URL(fluxUrl());
    expect(url.protocol).toBe('wss:');
    expect(url.hostname).toBe(FLUX_HOST);
    expect(url.pathname).toBe('/v2/listen');
    expect(url.searchParams.get('model')).toBe('flux-general-en');
    expect(url.searchParams.get('encoding')).toBe('linear16');
    expect(url.searchParams.get('sample_rate')).toBe('16000');
    // The early end-of-turn signal: inside the service's range (0.3 to 0.9) and not above its end-of-turn threshold (default 0.7).
    expect(url.searchParams.get('eager_eot_threshold')).toBe('0.3');
    // Opts the meeting audio out of Deepgram's Model Improvement Program: kept only as long as the request needs.
    expect(url.searchParams.get('mip_opt_out')).toBe('true');
    expect(url.username + url.password).toBe('');
    expect(fluxUrl.length).toBe(0); // takes no argument: nothing about the address can be set by a caller
  });
});

describe('FluxClient.open', () => {
  it('connects with the key in the subprotocol list, never in the URL', async () => {
    const { client } = make();
    const opening = client.open();
    const ws = FakeWs.instances[0];
    expect(ws.protocols).toEqual(['token', KEY]);
    expect(ws.url).toBe(fluxUrl());
    expect(ws.url).not.toContain(KEY);
    expect(ws.binaryType).toBe('arraybuffer');
    ws.accept();
    await expect(opening).resolves.toBeUndefined();
  });

  it('resolves when the socket opens, even if the service never says Connected', async () => {
    const { client } = make();
    const opening = client.open();
    const ws = FakeWs.instances[0];
    ws.readyState = 1;
    ws.onopen?.(); // no Connected message follows
    await expect(opening).resolves.toBeUndefined();
    expect(client.sendAudio(new ArrayBuffer(2560))).toBe(true);
  });

  it('rejects when the socket closes before it opens, with a message that names no key or address', async () => {
    const { client, handlers } = make();
    const opening = client.open();
    FakeWs.instances[0].serverCloses();
    const err = await opening.then(
      () => null,
      (e: Error) => e,
    );
    expect(err?.message).toBe('open-failed');
    expect(String(err?.stack ?? '')).not.toContain(KEY);
    expect(handlers.onClose).not.toHaveBeenCalled();
  });

  it('rejects on a socket error, on a service error and on a constructor that throws', async () => {
    const a = make();
    const p1 = a.client.open();
    FakeWs.instances[0].serverErrors();
    await expect(p1).rejects.toThrow('open-failed');

    const b = make();
    const p2 = b.client.open();
    FakeWs.instances[1].serverSays({ type: 'Error', code: 'INVALID_AUTH', description: 'x' });
    await expect(p2).rejects.toThrow('open-failed');

    const Throwing = class {
      constructor() {
        throw new Error(`cannot connect with ${KEY}`);
      }
    } as unknown as WebSocketCtor;
    const c = new FluxClient(KEY, { onMessage: vi.fn(), onClose: vi.fn() }, Throwing, 1000);
    const err = await c.open().then(
      () => null,
      (e: Error) => e,
    );
    expect(err?.message).toBe('open-failed');
  });

  it('rejects when the socket never opens, without calling onClose', async () => {
    vi.useFakeTimers();
    const { client, handlers } = make();
    const opening = client.open();
    const caught = opening.then(
      () => 'resolved',
      (e: Error) => e.message,
    );
    await vi.advanceTimersByTimeAsync(1001);
    expect(await caught).toBe('open-failed');
    expect(FakeWs.instances[0].closed).toBe(true);
    expect(handlers.onClose).not.toHaveBeenCalled();
  });

  it('rejects a constructor that throws at once, without the clock moving', async () => {
    vi.useFakeTimers();
    const Throwing = class {
      constructor() {
        throw new Error(`cannot connect with ${KEY}`);
      }
    } as unknown as WebSocketCtor;
    const c = new FluxClient(KEY, { onMessage: vi.fn(), onClose: vi.fn() }, Throwing, 1000);
    await expect(c.open()).rejects.toThrow('open-failed');
  });

  it('close() while connecting rejects the pending open at once and clears its timer', async () => {
    vi.useFakeTimers();
    const { client, handlers } = make();
    const opening = client.open();
    client.close();
    await expect(opening).rejects.toThrow('open-failed');
    expect(vi.getTimerCount()).toBe(0);
    expect(handlers.onClose).not.toHaveBeenCalled();
    expect(FakeWs.instances[0].closed).toBe(true);
  });

  it('a second open() rejects and makes no second socket: while connecting, open and after close', async () => {
    const { client } = make();
    const first = client.open();
    await expect(client.open()).rejects.toThrow('open-failed');
    FakeWs.instances[0].accept();
    await first;
    await expect(client.open()).rejects.toThrow('open-failed');
    client.close();
    await expect(client.open()).rejects.toThrow('open-failed');
    expect(FakeWs.instances).toHaveLength(1);
  });
});

describe('FluxClient close before open', () => {
  it('open() after a close() that came first rejects and makes no socket', async () => {
    const { client } = make();
    client.close();
    await expect(client.open()).rejects.toThrow('open-failed');
    expect(FakeWs.instances).toHaveLength(0);
  });
});

describe('FluxClient keeps the key out of its own properties', () => {
  it('JSON.stringify and util.inspect never show the key: before open, after open and after close', async () => {
    const { client } = make();
    const shows = (): void => {
      expect(JSON.stringify(client)).not.toContain(KEY);
      expect(inspect(client, { showHidden: true, depth: 5 })).not.toContain(KEY);
    };
    shows();
    const p = client.open();
    FakeWs.instances[0].accept();
    await p;
    shows();
    client.close();
    shows();
  });
});

describe('FluxClient after open', () => {
  async function opened() {
    const made = make();
    const p = made.client.open();
    FakeWs.instances[0].accept();
    await p;
    return { ...made, ws: FakeWs.instances[0] };
  }

  it('sends audio frames and reports whether they were sent', async () => {
    const { client, ws } = await opened();
    const frame = new ArrayBuffer(2560);
    expect(client.sendAudio(frame)).toBe(true);
    expect(ws.sent).toEqual([frame]);
  });

  it('refuses audio before open and when too much is queued', async () => {
    const early = make();
    expect(early.client.sendAudio(new ArrayBuffer(2560))).toBe(false);
    const { client, ws } = await opened();
    ws.bufferedAmount = MAX_BUFFERED_BYTES + 1;
    expect(client.sendAudio(new ArrayBuffer(2560))).toBe(false);
    expect(ws.sent).toEqual([]);
    ws.bufferedAmount = 0;
    expect(client.sendAudio(new ArrayBuffer(2560))).toBe(true);
  });

  it('passes turn events and warnings to the handler, nothing else', async () => {
    const { handlers, ws } = await opened();
    ws.serverSays(turnMsg);
    ws.serverSays({ type: 'Warning', code: 'SLOW', description: 'd' });
    ws.serverSays({ type: 'ConfigureSuccess' });
    ws.serverSays('{garbage');
    ws.serverSays({ type: 'Connected' });
    expect(handlers.onMessage.mock.calls.map((c) => c[0])).toEqual([
      { kind: 'turn', event: 'Update', turnIndex: 0, text: 'hello' },
      { kind: 'warning', code: 'SLOW' },
    ]);
  });

  it('passes a text frame through as a string and ignores a binary frame', async () => {
    const { handlers, ws } = await opened();
    const bytes = new TextEncoder().encode(JSON.stringify(turnMsg));
    ws.serverSendsBinary(bytes.buffer.slice(0) as ArrayBuffer); // same JSON, but binary: ignored
    expect(handlers.onMessage).not.toHaveBeenCalled();
    ws.serverSays(JSON.stringify(turnMsg)); // the same JSON as a text frame: delivered
    expect(handlers.onMessage).toHaveBeenCalledTimes(1);
  });

  it('ends with reason error when the service sends an error, and closes the socket', async () => {
    const { handlers, ws, client } = await opened();
    ws.serverSays({ type: 'Error', code: 'INTERNAL_SERVER_ERROR' });
    expect(handlers.onClose).toHaveBeenCalledExactlyOnceWith('error');
    expect(ws.closed).toBe(true);
    expect(client.sendAudio(new ArrayBuffer(2560))).toBe(false);
  });

  it('reports a server close once, as closed, and a socket error as error', async () => {
    const a = await opened();
    a.ws.serverCloses();
    a.ws.serverCloses();
    expect(a.handlers.onClose).toHaveBeenCalledExactlyOnceWith('closed');
    FakeWs.reset();
    const b = await opened();
    b.ws.serverErrors();
    expect(b.handlers.onClose).toHaveBeenCalledExactlyOnceWith('error');
  });

  it('close() sends CloseStream, closes, is idempotent and does not call onClose', async () => {
    const { client, handlers, ws } = await opened();
    client.close();
    client.close();
    expect(ws.sent).toEqual([JSON.stringify({ type: 'CloseStream' })]);
    expect(ws.closed).toBe(true);
    expect(handlers.onClose).not.toHaveBeenCalled();
    expect(client.sendAudio(new ArrayBuffer(2560))).toBe(false);
    await Promise.resolve(); // undici fires the close event on a microtask after an open socket is closed
    expect(handlers.onClose).not.toHaveBeenCalled();
  });

  it('ignores messages that arrive after close()', async () => {
    const { client, handlers, ws } = await opened();
    client.close();
    ws.serverSays(turnMsg);
    expect(handlers.onMessage).not.toHaveBeenCalled();
  });
});

const PASS = 'account-pass-'.padEnd(40, 'p');

describe('a pass from the account server', () => {
  it('travels as bearer in the subprotocol, never in the address, and the tag is added to the fixed address', async () => {
    const c = new FluxClient(
      { scheme: 'bearer', secret: PASS },
      { onMessage: vi.fn(), onClose: vi.fn() },
      Socket,
      1000,
      'abc_DEF-1',
    );
    const opened = c.open();
    const ws = FakeWs.instances.at(-1)!;
    ws.accept();
    await opened;
    expect(ws.protocols).toEqual(['bearer', PASS]);
    expect(ws.url).not.toContain(PASS);
    const url = new URL(ws.url);
    expect(`${url.protocol}//${url.host}${url.pathname}`).toBe(`wss://${FLUX_HOST}/v2/listen`);
    expect(url.searchParams.get('tag')).toBe('abc_DEF-1');
    expect(url.searchParams.get('model')).toBe(new URL(fluxUrl()).searchParams.get('model'));
  });

  it('a permanent key still travels as token, with no tag', async () => {
    const c = new FluxClient(KEY, { onMessage: vi.fn(), onClose: vi.fn() }, Socket, 1000);
    const opened = c.open();
    const ws = FakeWs.instances.at(-1)!;
    ws.accept();
    await opened;
    expect(ws.protocols).toEqual(['token', KEY]);
    expect(ws.url).toBe(fluxUrl());
  });

  it('the pass appears in no error, close reason, log line or dump, on a failed open or a socket error', async () => {
    const logs = [
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'error'),
      vi.spyOn(console, 'info'),
    ];
    const onClose = vi.fn();
    const failing = new FluxClient(
      { scheme: 'bearer', secret: PASS },
      { onMessage: vi.fn(), onClose },
      Socket,
      1000,
      'tag1',
    );
    const failed = failing.open();
    FakeWs.instances.at(-1)!.serverErrors();
    const err = await failed.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String((err as Error).message) + String((err as Error).stack)).not.toContain(PASS);

    const live = new FluxClient(
      { scheme: 'bearer', secret: PASS },
      { onMessage: vi.fn(), onClose },
      Socket,
      1000,
      'tag1',
    );
    const opened = live.open();
    const ws = FakeWs.instances.at(-1)!;
    ws.accept();
    await opened;
    ws.serverErrors();
    expect(onClose).toHaveBeenCalledWith('error');
    expect(JSON.stringify(onClose.mock.calls)).not.toContain(PASS);
    expect(inspect(live, { showHidden: true, depth: 5 })).not.toContain(PASS);
    for (const l of logs) expect(JSON.stringify(l.mock.calls)).not.toContain(PASS);
    vi.restoreAllMocks();
  });
});

describe('a tag that is not plain is left out', () => {
  it.each(['', 'a b', 'x&model=other', 'x#y', 'é', 'a'.repeat(129)])('%j gives the fixed address', (tag) => {
    expect(taggedFluxUrl(tag)).toBe(fluxUrl());
  });
  it('no tag gives the fixed address', () => {
    expect(taggedFluxUrl(null)).toBe(fluxUrl());
  });
  it('a client given a tag that is not plain opens at the fixed address and the meeting goes on', async () => {
    const c = new FluxClient(
      { scheme: 'bearer', secret: PASS },
      { onMessage: vi.fn(), onClose: vi.fn() },
      Socket,
      1000,
      'x&model=other',
    );
    const opened = c.open();
    const ws = FakeWs.instances.at(-1)!;
    ws.accept();
    await opened;
    expect(ws.url).toBe(fluxUrl());
  });
});
