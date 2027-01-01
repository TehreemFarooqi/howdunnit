import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false }, safeStorage: {} }));

import { ListenRefusal } from '../../../../src/shared/account-reasons';
import { createListenClient } from '../../../../src/main/services/account/listen-client';
import { onAccountSessionRefused } from '../../../../src/main/services/llm/account-refusal-watch';

const HOST = 'https://api.howdunnit.com';
const CRED = 'synthetic-credential';
const MEETING = '0b6f8a7e-3c1d-4f5a-9e2b-7d4c1a2b3c4d';
const SESSION = '00000000-0000-4000-8000-000000000001';
const PASS = 'account-pass-'.padEnd(40, 'p');
const GRANT = { token: PASS, expiresIn: 30, tag: 'tag_1', sessionId: SESSION };

const refusal = (code: string, status: number) =>
  Response.json({ type: 'error', error: { type: code, message: 'x' } }, { status });
function stub(reply: () => Response | Promise<Response>) {
  const seen: Request[] = [];
  vi.stubGlobal('fetch', async (i: RequestInfo | URL, init?: RequestInit) => {
    seen.push(new Request(i, init));
    return reply();
  });
  return seen;
}
const client = (over = {}) => createListenClient({ origin: () => HOST, credential: () => CRED, ...over });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  onAccountSessionRefused(null);
});

describe('asking for a pass', () => {
  it('posts the meeting and the stream with the credential, refusing redirects, and returns the pass', async () => {
    const seen = stub(() => Response.json(GRANT));
    expect(await client().token(MEETING, 'mic')).toEqual(GRANT);
    expect(seen[0]!.url).toBe(`${HOST}/listen/token`);
    expect(seen[0]!.method).toBe('POST');
    expect(seen[0]!.headers.get('x-api-key')).toBe(CRED);
    expect(seen[0]!.redirect).toBe('error');
    expect(await seen[0]!.json()).toEqual({ meetingId: MEETING, stream: 'mic' });
  });

  it('hands on a tag that is not plain: the speech layer decides what to do with it', async () => {
    stub(() => Response.json({ ...GRANT, tag: 'a b' }));
    expect((await client().token(MEETING, 'pc')).tag).toBe('a b');
  });

  it('signed out on this PC: refused as not_signed_in without any request', async () => {
    const seen = stub(() => Response.json(GRANT));
    await expect(client({ credential: () => null }).token(MEETING, 'pc')).rejects.toMatchObject({
      reason: 'not_signed_in',
    });
    expect(seen).toHaveLength(0);
  });

  it.each([
    ['listening_paused', 403],
    ['allowance_used', 402],
    ['answers_used', 402],
    ['meeting_elsewhere', 409],
    ['rate_limited', 403],
    ['account_stopped', 403],
  ])('a %s refusal rejects with that code', async (code, status) => {
    stub(() => refusal(code, status));
    const err = await client()
      .token(MEETING, 'pc')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ListenRefusal);
    expect((err as ListenRefusal).reason).toBe(code);
  });

  it('a 401 without a code is not_signed_in, and has the account state read again', async () => {
    const reread = vi.fn();
    onAccountSessionRefused(reread);
    stub(() => new Response('no', { status: 401 }));
    await expect(client().token(MEETING, 'pc')).rejects.toMatchObject({ reason: 'not_signed_in' });
    await vi.waitFor(() => expect(reread).toHaveBeenCalledOnce());
  });

  it.each([
    ['a 502', () => new Response('x', { status: 502 })],
    ['a 200 that is not a pass', () => Response.json({ token: 'short' })],
    ['a 200 whose body is not JSON', () => new Response('not json', { status: 200 })],
    ['a pass with a space in it', () => Response.json({ ...GRANT, token: `${PASS} x` })],
    ['a life of 0 seconds', () => Response.json({ ...GRANT, expiresIn: 0 })],
    ['a life of 31 seconds', () => Response.json({ ...GRANT, expiresIn: 31 })],
    ['a tag that is not a string', () => Response.json({ ...GRANT, tag: 5 })],
    [
      'a session id in capitals',
      () => Response.json({ ...GRANT, sessionId: SESSION.replace('a', 'A').replace('0000', 'ABCD') }),
    ],
    ['a session id that is not an id', () => Response.json({ ...GRANT, sessionId: 'abc' })],
    ['a refusal code the listening list does not know', () => refusal('model_not_allowed', 403)],
    ['a thrown fetch', () => Promise.reject(new TypeError('offline'))],
  ])('%s cannot be reached: a plain error that carries no reply', async (_n, reply) => {
    stub(reply as () => Response);
    const err = await client()
      .token(MEETING, 'pc')
      .catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(ListenRefusal);
    expect((err as Error).message).toBe('listen-unreachable');
    // A request that never went out used no pass.
    expect((err as { unsent?: true }).unsent).toBe(_n === 'a thrown fetch' ? true : undefined);
  });

  it('a request that takes longer than the time allowed cannot be reached', async () => {
    vi.stubGlobal(
      'fetch',
      (_i: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_res, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('aborted')))),
    );
    const err = await client({ timeoutMs: 20 })
      .token(MEETING, 'pc')
      .catch((e: unknown) => e);
    expect((err as Error).message).toBe('listen-unreachable');
  });
});

describe('reporting a minute', () => {
  it('posts the session id and keeps listening on 204', async () => {
    const seen = stub(() => new Response(null, { status: 204 }));
    expect(await client().minute(SESSION)).toBe('continue');
    expect(seen[0]!.url).toBe(`${HOST}/listen/minute`);
    expect(seen[0]!.headers.get('x-api-key')).toBe(CRED);
    expect(seen[0]!.redirect).toBe('error');
    expect(await seen[0]!.json()).toEqual({ sessionId: SESSION });
  });

  it('a refusal stops listening with its code', async () => {
    stub(() => refusal('allowance_used', 402));
    expect(await client().minute(SESSION)).toBe('allowance_used');
  });

  it('a report on a meeting that was taken over stops listening with that code', async () => {
    stub(() => refusal('meeting_elsewhere', 409));
    expect(await client().minute(SESSION)).toBe('meeting_elsewhere');
  });

  it('a 401 without a code stops listening as not_signed_in', async () => {
    stub(() => new Response('no', { status: 401 }));
    expect(await client().minute(SESSION)).toBe('not_signed_in');
  });

  it('a minute report that cannot be sent keeps listening', async () => {
    stub(() => Promise.reject(new TypeError('offline')));
    expect(await client().minute(SESSION)).toBe('continue');
    stub(() => new Response('x', { status: 503 }));
    expect(await client().minute(SESSION)).toBe('continue');
  });

  it('signed out on this PC: stops with not_signed_in, without a request', async () => {
    const seen = stub(() => new Response(null, { status: 204 }));
    expect(await client({ credential: () => null }).minute(SESSION)).toBe('not_signed_in');
    expect(seen).toHaveLength(0);
  });
});

describe('nothing secret leaves main', () => {
  it('no console line and no error carries the pass or the credential, whatever the reply', async () => {
    const lines: string[] = [];
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const)
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    const errors: unknown[] = [];
    const replies: Array<() => Response | Promise<Response>> = [
      () => Response.json(GRANT),
      () => Response.json({ ...GRANT, sessionId: 'bad' }),
      () => Response.json({ ...GRANT, expiresIn: 99 }),
      () => refusal('rate_limited', 403),
      () => new Response(`${PASS} ${CRED}`, { status: 500 }),
      () => new Response(`${PASS} ${CRED}`, { status: 200 }),
      () => Promise.reject(new TypeError(`offline ${PASS} ${CRED}`)),
    ];
    for (const reply of replies) {
      stub(reply);
      await client()
        .token(MEETING, 'pc')
        .catch((e: unknown) => errors.push(e));
      await client().minute(SESSION);
    }
    expect(errors.length).toBeGreaterThanOrEqual(5);
    const all = [...lines, ...errors.map((e) => `${(e as Error).message} ${String((e as Error).stack)}`)].join('\n');
    expect(all).not.toContain(PASS);
    expect(all).not.toContain(CRED);
  });
});
