import { createServer, type ServerResponse } from 'node:http';
import { knownResetsAt, noteResetsAt } from '../../../../src/main/services/account/reset-day';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { lastReadHadPlan } from '../../../../src/main/services/account/plan-gate';
import {
  AccountService,
  REDEEM_TIMEOUT_MS,
  REVOKE_TIMEOUT_MS,
  SIGN_IN_WINDOW_MS,
} from '../../../../src/main/services/account/account-service';

const CODE = 'B'.repeat(32);

const summary = (over: Record<string, unknown> = {}) => ({
  email: 'a@b.test',
  status: 'active',
  plan: { id: 'starter', name: 'Starter' },
  limits: { meetingMinutes: 240, typedQuestions: 30, projects: 2 },
  used: { meetingMinutes: 80, typedQuestions: 4, projects: 1 },
  projectWorkUsed: false,
  answersUsedUp: false,
  resetsAt: '2027-01-01T00:00:00.000Z',
  ...over,
});

const revokedWith = (calls: Request[], tok: string) =>
  calls.some(
    (c) => c.method === 'POST' && new URL(c.url).pathname === '/app/sign-out' && c.headers.get('x-api-key') === tok,
  );

function setup(over: Partial<ConstructorParameters<typeof AccountService>[0]> = {}) {
  let now = 1_000_000;
  let token: string | null = null;
  const opened: string[] = [];
  const calls: Request[] = [];
  const deps = {
    openExternal: async (u: string) => void opened.push(u),
    fetch: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const r = new Request(input, init);
      calls.push(r);
      if (new URL(r.url).pathname === '/app/token') return Response.json({ token: 'session-tok', email: 'a@b.test' });
      if (new URL(r.url).pathname === '/app/sign-out') return new Response(null, { status: 204 });
      return Response.json(summary({ status: 'pending', plan: null, limits: null }));
    }) as unknown as typeof fetch,
    now: () => now,
    host: () => 'https://api.howdunnit.com',
    readToken: () => token,
    writeToken: async (t: string) => void (token = t),
    clearToken: async () => void (token = null),
    meetingActive: () => false,
    onChange: vi.fn(),
    ...over,
  };
  const svc = new AccountService(deps);
  const stateOf = () => new URL(opened.at(-1)!).searchParams.get('state')!;
  return { svc, deps, opened, calls, stateOf, advance: (ms: number) => (now += ms), token: () => token };
}

describe('account sign-in', () => {
  it('opens only the account host sign-in page with an S256 challenge and a state', async () => {
    const t = setup();
    await t.svc.startSignIn();
    const u = new URL(t.opened[0]);
    expect(u.origin + u.pathname).toBe('https://api.howdunnit.com/app/sign-in');
    expect(u.searchParams.get('challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(u.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it('tells the page how long it will still accept the sign-in, counted from its start', async () => {
    const t = setup();
    const started = await t.svc.startSignIn();
    expect(started.expiresInMs).toBe(SIGN_IN_WINDOW_MS);
  });

  it('asks the page to read as sign-up only when told to', async () => {
    const t = setup();
    await t.svc.startSignIn('sign-up');
    await t.svc.startSignIn('sign-in');
    await t.svc.startSignIn();
    expect(new URL(t.opened[0]).searchParams.get('mode')).toBe('sign-up');
    expect(new URL(t.opened[1]).searchParams.has('mode')).toBe(false);
    expect(new URL(t.opened[2]).searchParams.has('mode')).toBe(false);
    expect(new URL(t.opened[0]).searchParams.get('challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('redeems a matching link once, with the verifier, and stores the token', async () => {
    const t = setup();
    await t.svc.startSignIn();
    const link = `howdunnit://signed-in?code=${CODE}&state=${t.stateOf()}`;
    await t.svc.acceptLink(link);
    expect(t.token()).toBe('session-tok');
    const body = await t.calls[0].clone().json();
    expect(body).toEqual({ code: CODE, verifier: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
    await t.svc.acceptLink(link); // replay
    expect(t.calls.filter((c) => new URL(c.url).pathname === '/app/token')).toHaveLength(1);
  });

  it('drops a link with an unknown state, or after the window, without calling the server', async () => {
    const t = setup();
    await t.svc.acceptLink(`howdunnit://signed-in?code=${CODE}&state=${'z'.repeat(22)}`);
    await t.svc.startSignIn();
    t.advance(SIGN_IN_WINDOW_MS + 1);
    await t.svc.acceptLink(`howdunnit://signed-in?code=${CODE}&state=${t.stateOf()}`);
    expect(t.calls).toHaveLength(0);
    expect(t.token()).toBeNull();
  });

  it('redeems a pasted code with the pending sign-in, and says why when it cannot', async () => {
    const t = setup();
    expect(await t.svc.acceptPastedCode(CODE)).toEqual({ ok: false, reason: 'no-sign-in' });
    await t.svc.startSignIn();
    expect(await t.svc.acceptPastedCode('nope')).toEqual({ ok: false, reason: 'bad-code' });
    expect(await t.svc.acceptPastedCode(` ${CODE}\n`)).toEqual({ ok: true });
    expect(t.token()).toBe('session-tok');
  });

  it('says expired for a pasted code after the window', async () => {
    const t = setup();
    await t.svc.startSignIn();
    t.advance(SIGN_IN_WINDOW_MS + 1);
    expect(await t.svc.acceptPastedCode(CODE)).toEqual({ ok: false, reason: 'expired' });
  });

  it('says the code was refused for a 400, and server for a network failure, a 5xx or a malformed reply; nothing is stored', async () => {
    const cases: Array<[() => Promise<Response>, string]> = [
      [async () => Response.json({ type: 'error', error: { type: 'invalid_grant' } }, { status: 400 }), 'code-refused'],
      [async () => new Response('no', { status: 400 }), 'code-refused'],
      [async () => new Response('x', { status: 503 }), 'server'],
      [
        async () => {
          throw new TypeError('offline');
        },
        'server',
      ],
      [async () => Response.json({ token: '' }), 'server'],
      [async () => Response.json({ nope: 1 }), 'server'],
    ];
    for (const [reply, reason] of cases) {
      const t = setup({ fetch: reply as unknown as typeof fetch });
      await t.svc.startSignIn();
      expect(await t.svc.acceptPastedCode(CODE)).toEqual({ ok: false, reason });
      expect(t.token()).toBeNull();
    }
  });

  it('forgets at sign-out the day that account’s limits start again', async () => {
    const t = setup();
    await t.deps.writeToken('session-tok');
    noteResetsAt('9999-01-01T00:00:00.000Z');
    await t.svc.signOut();
    expect(knownResetsAt()).toBeNull();
  });

  it('signs out on the server and deletes the token even when the server is unreachable', async () => {
    const t = setup({
      fetch: (async () => {
        throw new TypeError('offline');
      }) as unknown as typeof fetch,
    });
    await t.deps.writeToken('session-tok');
    await t.svc.signOut();
    expect(t.token()).toBeNull();
  });

  it('reports signed out without a network call when there is no token', async () => {
    const t = setup();
    expect(await t.svc.status()).toEqual({ signedIn: false });
    expect(t.calls).toHaveLength(0);
  });
});

describe('whether the account was last read as having a plan', () => {
  it('follows each read, keeps what it knew when a read fails, and forgets at sign-out', async () => {
    let reply = async (): Promise<Response> => Response.json(summary());
    const t = setup({
      fetch: (async (input: RequestInfo | URL) =>
        String(input).endsWith('/app/account') ? reply() : new Response(null, { status: 204 })) as typeof fetch,
    });
    await t.deps.writeToken('tok');
    await t.svc.status();
    expect(lastReadHadPlan()).toBe(true);
    reply = async () => {
      throw new TypeError('offline');
    };
    await t.svc.status();
    expect(lastReadHadPlan()).toBe(true);
    reply = async () => Response.json(summary({ status: 'pending', plan: null, limits: null }));
    await t.svc.status();
    expect(lastReadHadPlan()).toBe(false);
    reply = async () => Response.json(summary());
    await t.svc.status();
    await t.svc.signOut();
    expect(lastReadHadPlan()).toBe(false);
  });
});

describe('account status', () => {
  const body = summary();
  it('sends the token to the account host and returns the validated body', async () => {
    const t = setup({ readToken: () => 'tok', fetch: (async () => Response.json(body)) as unknown as typeof fetch });
    expect(await t.svc.status()).toEqual({ signedIn: true, ...body });
  });
  it('a 401 means signed out', async () => {
    const t = setup({
      readToken: () => 'tok',
      fetch: (async () => new Response(null, { status: 401 })) as unknown as typeof fetch,
    });
    expect(await t.svc.status()).toEqual({ signedIn: false });
  });
  it('a 401 for the stored token clears it and tells the pages', async () => {
    let token: string | null = 'tok';
    const t = setup({
      readToken: () => token,
      clearToken: async () => void (token = null),
      fetch: (async () => new Response(null, { status: 401 })) as unknown as typeof fetch,
    });
    expect(await t.svc.status()).toEqual({ signedIn: false });
    expect(token).toBeNull();
    expect(t.deps.onChange).toHaveBeenCalledTimes(1);
  });
  it('a refusal with one of the server codes is reported with that code, and the token stays stored', async () => {
    let token: string | null = 'tok';
    const t = setup({
      readToken: () => token,
      clearToken: async () => void (token = null),
      fetch: (async () =>
        Response.json(
          { type: 'error', error: { type: 'hosted_paused', message: 'm' } },
          { status: 403 },
        )) as unknown as typeof fetch,
    });
    expect(await t.svc.status()).toEqual({ signedIn: true, unavailable: 'hosted_paused' });
    expect(token).toBe('tok');
    expect(t.deps.onChange).not.toHaveBeenCalled();
  });
  it('a code that is not one of the eight, a 5xx, a network failure and a malformed body are all unreadable, with nothing of them kept', async () => {
    const replies: Array<() => Promise<Response>> = [
      async () => new Response('x', { status: 500 }),
      async () =>
        Response.json({ type: 'error', error: { type: 'overloaded_error', message: 'secret-tok' } }, { status: 529 }),
      async () => Response.json({ type: 'error', error: { type: 'allowance_used' } }, { status: 500 }),
      async () => {
        throw new TypeError('offline secret-tok');
      },
      async () => Response.json({ email: 1 }),
      async () => Response.json({ ...body, status: 'weird' }),
      async () => new Response('SECRET-BODY-TEXT'),
    ];
    for (const [i, reply] of replies.entries()) {
      const t = setup({ readToken: () => 'secret-tok', fetch: reply as unknown as typeof fetch });
      const got = await t.svc.status();
      // The one reply that carries a real code under a 500 is still its code: the code, not the status, says why.
      expect(got).toEqual({ signedIn: true, unavailable: i === 2 ? 'allowance_used' : 'unreadable' });
      expect(JSON.stringify(got)).not.toContain('secret-tok');
    }
  });
});

/** A fetch whose /app/token reply waits until the test releases it, so a race can be staged. */
function slowToken() {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const calls: Request[] = [];
  const fetch: typeof globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const r = new Request(input, init);
    calls.push(r);
    if (new URL(r.url).pathname === '/app/token') {
      await gate;
      return Response.json({ token: 'late-tok', email: 'a@b.test' });
    }
    return new Response(null, { status: 204 });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls, release };
}

describe('sign-in races', () => {
  it('a redemption that finishes after sign-out stores nothing and revokes its token', async () => {
    const slow = slowToken();
    const t = setup({ fetch: slow.fetch });
    await t.svc.startSignIn();
    const done = t.svc.acceptPastedCode(CODE);
    await t.svc.signOut();
    slow.release();
    expect(await done).toEqual({ ok: false, reason: 'superseded' });
    expect(t.token()).toBeNull();
    const revoke = slow.calls.find(
      (c) => new URL(c.url).pathname === '/app/sign-out' && c.headers.get('x-api-key') === 'late-tok',
    );
    expect(revoke).toBeDefined();
  });

  it('sign-out clears the local token before the server answers, and never deletes a newer sign-in', async () => {
    let releaseRevoke!: () => void;
    const revokeGate = new Promise<void>((r) => (releaseRevoke = r));
    const t = setup({
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const r = new Request(input, init);
        if (new URL(r.url).pathname === '/app/sign-out') {
          await revokeGate;
          return new Response(null, { status: 204 });
        }
        return Response.json({ token: 'new-tok', email: 'a@b.test' });
      }) as unknown as typeof fetch,
    });
    await t.deps.writeToken('old-tok');
    const out = t.svc.signOut();
    await vi.waitFor(() => expect(t.token()).toBeNull()); // cleared while the revocation is still waiting
    await t.svc.startSignIn();
    expect(await t.svc.acceptPastedCode(CODE)).toEqual({ ok: true });
    releaseRevoke();
    await out;
    expect(t.token()).toBe('new-tok');
  });

  it('sends every account request with redirects refused', async () => {
    const inits: (RequestInit | undefined)[] = [];
    const t = setup({
      fetch: (async (_i: RequestInfo | URL, init?: RequestInit) => {
        inits.push(init);
        return Response.json({
          token: 'tok',
          email: 'a@b.test',
          status: 'pending',
        });
      }) as unknown as typeof fetch,
    });
    await t.svc.startSignIn();
    await t.svc.acceptPastedCode(CODE);
    await t.svc.status();
    await t.svc.signOut();
    expect(inits.length).toBe(3);
    for (const i of inits) expect(i?.redirect).toBe('error');
  });

  it('a redemption that finishes after a newer sign-in started stores nothing', async () => {
    const slow = slowToken();
    const t = setup({ fetch: slow.fetch });
    await t.svc.startSignIn();
    const done = t.svc.acceptPastedCode(CODE);
    await t.svc.startSignIn();
    slow.release();
    expect(await done).toEqual({ ok: false, reason: 'superseded' });
    expect(t.token()).toBeNull();
    expect(revokedWith(slow.calls, 'late-tok')).toBe(true);
  });

  it('a redemption that finishes once a meeting has started stores nothing', async () => {
    const slow = slowToken();
    let meeting = false;
    const t = setup({ fetch: slow.fetch, meetingActive: () => meeting });
    await t.svc.startSignIn();
    const done = t.svc.acceptPastedCode(CODE);
    meeting = true;
    slow.release();
    expect(await done).toEqual({ ok: false, reason: 'meeting-running' });
    expect(t.token()).toBeNull();
    expect(revokedWith(slow.calls, 'late-tok')).toBe(true);
  });

  it('during a meeting a link is dropped and a pasted code refused, both without a network call', async () => {
    let meeting = false;
    const t = setup({ meetingActive: () => meeting });
    await t.svc.startSignIn();
    meeting = true;
    await t.svc.acceptLink(`howdunnit://signed-in?code=${CODE}&state=${t.stateOf()}`);
    expect(await t.svc.acceptPastedCode(CODE)).toEqual({ ok: false, reason: 'meeting-running' });
    expect(t.calls).toHaveLength(0);
    meeting = false;
    expect(await t.svc.acceptPastedCode(CODE)).toEqual({ ok: true }); // the pending sign-in survived the meeting
  });
});

describe('request shapes', () => {
  it('pins the redeem, status and revoke requests', async () => {
    const t = setup();
    await t.svc.startSignIn();
    await t.svc.acceptPastedCode(CODE);
    await t.svc.status();
    await t.svc.signOut();
    const [redeem, status, revoke] = t.calls;
    expect(redeem.method).toBe('POST');
    expect(new URL(redeem.url).origin + new URL(redeem.url).pathname).toBe('https://api.howdunnit.com/app/token');
    expect(redeem.headers.get('content-type')).toBe('application/json');
    expect(redeem.headers.get('x-api-key')).toBeNull();
    expect(status.method).toBe('GET');
    expect(new URL(status.url).origin + new URL(status.url).pathname).toBe('https://api.howdunnit.com/app/account');
    expect(status.headers.get('x-api-key')).toBe('session-tok');
    expect(revoke.method).toBe('POST');
    expect(new URL(revoke.url).origin + new URL(revoke.url).pathname).toBe('https://api.howdunnit.com/app/sign-out');
    expect(revoke.headers.get('x-api-key')).toBe('session-tok');
  });
});

describe('a second sign-in while signed in', () => {
  it('stores the new token and revokes the old one on the server', async () => {
    const t = setup();
    await t.deps.writeToken('old-tok');
    await t.svc.startSignIn();
    expect(await t.svc.acceptPastedCode(CODE)).toEqual({ ok: true });
    expect(t.token()).toBe('session-tok');
    expect(revokedWith(t.calls, 'old-tok')).toBe(true);
    expect(revokedWith(t.calls, 'session-tok')).toBe(false);
  });
});

describe('status races', () => {
  const body = summary();
  function gated(replies: (tok: string) => Response) {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let first = true;
    const calls: Request[] = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const r = new Request(input, init);
      calls.push(r);
      if (first) {
        first = false;
        await gate;
      }
      return replies(r.headers.get('x-api-key') ?? '');
    }) as unknown as typeof globalThis.fetch;
    return { fetch, release, calls };
  }

  it('an old-token reply that lands after sign-out says signed out', async () => {
    const g = gated(() => Response.json(body));
    let token: string | null = 'old-tok';
    const t = setup({ fetch: g.fetch, readToken: () => token, clearToken: async () => void (token = null) });
    const pending = t.svc.status();
    await t.svc.signOut();
    g.release();
    expect(await pending).toEqual({ signedIn: false });
  });

  it('an old-token 401 that lands after a new sign-in reports the new session', async () => {
    const g = gated((tok) => (tok === 'old-tok' ? new Response(null, { status: 401 }) : Response.json(body)));
    let token: string | null = 'old-tok';
    const t = setup({ fetch: g.fetch, readToken: () => token });
    const pending = t.svc.status();
    token = 'new-tok';
    g.release();
    expect(await pending).toEqual({ signedIn: true, ...body });
    expect(g.calls.map((c) => c.headers.get('x-api-key'))).toEqual(['old-tok', 'new-tok']);
    expect(token).toBe('new-tok'); // the old token's 401 did not clear the new session
  });
});

describe('an account read the server never answers', () => {
  it('ends as unreadable within the time given, and keeps the token', async () => {
    const hang = (async (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_res, rej) => {
        init?.signal?.addEventListener('abort', () => rej(new Error('aborted')));
      })) as unknown as typeof fetch;
    const t = setup({ readToken: () => 'tok', fetch: hang, statusTimeoutMs: 20 });
    expect(await t.svc.status()).toEqual({ signedIn: true, unavailable: 'unreadable' });
    expect(t.deps.onChange).not.toHaveBeenCalled();
  });
});

describe('what the server may send back', () => {
  it.each([
    summary({ used: { meetingMinutes: -1, typedQuestions: 0, projects: 1 } }),
    summary({ limits: { meetingMinutes: 1.5, typedQuestions: 1, projects: 1 } }),
    summary({ limits: { meetingMinutes: 1, projects: 1 } }),
    summary({ used: { meetingMinutes: 1, projects: 1 } }),
    summary({ resetsAt: '2027-01-01' }),
    summary({ status: 'active', plan: null, limits: null }),
    summary({ email: '' }),
    summary({ email: 'a'.repeat(321) }),
    { email: 'a@b.test', status: 'active', allowanceUsedMicros: 1, allowanceMicros: 9 },
  ])('status refuses %j', async (bad) => {
    const t = setup({ readToken: () => 'tok', fetch: (async () => Response.json(bad)) as unknown as typeof fetch });
    expect(await t.svc.status()).toEqual({ signedIn: true, unavailable: 'unreadable' });
  });

  it('a pending account with no plan is readable', async () => {
    const pending = summary({ status: 'pending', plan: null, limits: null });
    const t = setup({ readToken: () => 'tok', fetch: (async () => Response.json(pending)) as unknown as typeof fetch });
    expect(await t.svc.status()).toEqual({ signedIn: true, ...pending });
  });

  it('redeem refuses a token the server would itself refuse as too long (over 256), and stores nothing', async () => {
    const t = setup({ fetch: (async () => Response.json({ token: 'x'.repeat(257) })) as unknown as typeof fetch });
    await t.svc.startSignIn();
    expect(await t.svc.acceptPastedCode(CODE)).toEqual({ ok: false, reason: 'server' });
    expect(t.token()).toBeNull();
    const ok = setup({ fetch: (async () => Response.json({ token: 'x'.repeat(256) })) as unknown as typeof fetch });
    await ok.svc.startSignIn();
    expect(await ok.svc.acceptPastedCode(CODE)).toEqual({ ok: true });
  });
});

describe('the billing of an account with a plan', () => {
  const billing = { period: 'year', status: 'active', renewsAt: '2027-12-18T09:00:00.000Z', endsAt: null };

  it('is passed on exactly as the server described it', async () => {
    const body = summary({ billing });
    const t = setup({ readToken: () => 'tok', fetch: (async () => Response.json(body)) as unknown as typeof fetch });
    expect(await t.svc.status()).toEqual({ signedIn: true, ...body });
  });

  it('may be null: an account with no subscription', async () => {
    const body = summary({ status: 'pending', plan: null, limits: null, billing: null });
    const t = setup({ readToken: () => 'tok', fetch: (async () => Response.json(body)) as unknown as typeof fetch });
    expect(await t.svc.status()).toEqual({ signedIn: true, ...body });
  });

  it.each([
    { ...billing, period: 'week' },
    { ...billing, renewsAt: 'tomorrow' },
    { ...billing, endsAt: 5 },
    { period: 'year' },
  ])('refuses %j as unreadable', async (bad) => {
    const body = summary({ billing: bad });
    const t = setup({ readToken: () => 'tok', fetch: (async () => Response.json(body)) as unknown as typeof fetch });
    expect(await t.svc.status()).toEqual({ signedIn: true, unavailable: 'unreadable' });
  });
});

describe('opening the website', () => {
  it('opens the privacy page on the account host for a signed-out person, with no request and no token', async () => {
    const t = setup({ readToken: () => null });
    await t.svc.openWeb('privacy');
    expect(t.opened).toEqual(['https://api.howdunnit.com/privacy']);
    expect(t.calls).toHaveLength(0);
  });

  it('opens the pricing page and the account page on the account host, and nothing else', async () => {
    const t = setup();
    await t.svc.openWeb('pricing');
    await t.svc.openWeb('account');
    expect(t.opened).toEqual(['https://api.howdunnit.com/pricing', 'https://api.howdunnit.com/account']);
    expect(t.calls).toHaveLength(0); // no request is made and no token is sent
  });

  it('follows the host the account is configured for', async () => {
    const t = setup({ host: () => 'http://127.0.0.1:4010' });
    await t.svc.openWeb('pricing');
    expect(t.opened).toEqual(['http://127.0.0.1:4010/pricing']);
  });
});

describe('sign-in bookkeeping', () => {
  it('a finished sign-in leaves nothing pending, a failed one stays used', async () => {
    const t = setup();
    await t.svc.startSignIn();
    expect(await t.svc.acceptPastedCode(CODE)).toEqual({ ok: true });
    expect(await t.svc.acceptPastedCode(CODE)).toEqual({ ok: false, reason: 'no-sign-in' });
    const f = setup({ fetch: (async () => new Response('no', { status: 400 })) as unknown as typeof fetch });
    await f.svc.startSignIn();
    expect(await f.svc.acceptPastedCode(CODE)).toEqual({ ok: false, reason: 'code-refused' });
    // The sign-in was spent, and its time is not up: the person is told to start again, not that it ran out of time.
    expect(await f.svc.acceptPastedCode(CODE)).toEqual({ ok: false, reason: 'code-refused' });
    f.advance(SIGN_IN_WINDOW_MS + 1);
    expect(await f.svc.acceptPastedCode(CODE)).toEqual({ ok: false, reason: 'expired' });
  });

  it('sign-out still tells the page and revokes the token when deleting it fails', async () => {
    const t = setup({
      clearToken: async () => {
        throw new Error('disk');
      },
    });
    await t.deps.writeToken('old-tok');
    await expect(t.svc.signOut()).rejects.toThrow();
    expect(t.deps.onChange).toHaveBeenCalled();
    expect(revokedWith(t.calls, 'old-tok')).toBe(true);
  });
});

describe('revoking is best effort and bounded', () => {
  it('sign-out finishes when the server never answers: the local sign-out is done at once and the revoke gives up', async () => {
    vi.useFakeTimers();
    try {
      let aborted = false;
      const t = setup({
        fetch: ((_u: unknown, init?: RequestInit) => {
          init?.signal?.addEventListener('abort', () => (aborted = true));
          return new Promise<Response>(() => undefined);
        }) as unknown as typeof fetch,
      });
      await t.deps.writeToken('old-tok');
      let done = false;
      const out = t.svc.signOut().then(() => (done = true));
      await vi.advanceTimersByTimeAsync(0);
      expect(t.token()).toBeNull();
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(REVOKE_TIMEOUT_MS);
      await out;
      expect(done).toBe(true);
      expect(aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a replaced token is revoked within the same bound, and the new sign-in has finished by then', async () => {
    vi.useFakeTimers();
    try {
      let token: string | null = 'old-tok';
      const t = setup({
        readToken: () => token,
        writeToken: async (v: string) => void (token = v),
        fetch: ((input: RequestInfo | URL) =>
          new URL(String(input)).pathname === '/app/token'
            ? Promise.resolve(Response.json({ token: 'new-tok', email: 'a@b.test' }))
            : new Promise<Response>(() => undefined)) as unknown as typeof fetch,
      });
      await t.svc.startSignIn();
      const pasted = t.svc.acceptPastedCode(CODE);
      await vi.advanceTimersByTimeAsync(REVOKE_TIMEOUT_MS + 1);
      expect(await pasted).toEqual({ ok: true });
      expect(token).toBe('new-tok');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('status: a 401 clears only the token that was sent', () => {
  it('keeps a newer token that was stored after the 401 came back, while the clear waited its turn', async () => {
    let stored: string | null = 'old-tok';
    let reads = 0;
    const t = setup({
      fetch: vi.fn(async () => new Response(null, { status: 401 })) as unknown as typeof fetch,
      // Reads: 1 the token to send, 2 the check after the reply, 3 the check inside the lock. A sign-in lands just before the third.
      readToken: () => {
        reads += 1;
        if (reads === 3) stored = 'new-tok';
        return stored;
      },
      writeToken: async (v: string) => void (stored = v),
      clearToken: vi.fn(async () => void (stored = null)),
    });
    expect(await t.svc.status()).toEqual({ signedIn: false });
    expect(t.deps.clearToken).not.toHaveBeenCalled();
    expect(stored).toBe('new-tok');
  });
});

describe('a sign-in the browser hands back that fails', () => {
  const linkFor = (t: ReturnType<typeof setup>): string => `howdunnit://signed-in?code=${CODE}&state=${t.stateOf()}`;
  const answering = (reply: () => Promise<Response>) => reply as unknown as typeof fetch;
  const offline = answering(async () => {
    throw new TypeError('offline SECRET');
  });

  it.each([
    ['the server cannot be reached', offline, 'server'],
    ['the server fails', answering(async () => new Response('SECRET', { status: 503 })), 'server'],
    ['the server refuses the code', answering(async () => new Response('SECRET', { status: 400 })), 'code-refused'],
  ])('when %s, tells the pages, and the state says why until a new sign-in starts', async (_what, fetch, reason) => {
    const t = setup({ fetch });
    await t.svc.startSignIn();
    await t.svc.acceptLink(linkFor(t));
    expect(t.deps.onChange).toHaveBeenCalledTimes(1);
    expect(await t.svc.status()).toEqual({ signedIn: false, signInFailed: reason });
    await t.svc.startSignIn();
    expect(await t.svc.status()).toEqual({ signedIn: false });
  });

  it('says nothing of a link that does not belong to the sign-in: a page or program could have made it', async () => {
    const t = setup({ fetch: offline });
    await t.svc.startSignIn();
    await t.svc.acceptLink(`howdunnit://signed-in?code=${CODE}&state=${'z'.repeat(22)}`);
    await t.svc.acceptLink('howdunnit://signed-in?code=nope');
    expect(t.deps.onChange).not.toHaveBeenCalled();
    expect(await t.svc.status()).toEqual({ signedIn: false });
  });

  it('says nothing once a newer sign-in has started, or after a sign-out', async () => {
    for (const next of ['startSignIn', 'signOut'] as const) {
      const slow = slowToken();
      const t = setup({ fetch: slow.fetch });
      await t.svc.startSignIn();
      const done = t.svc.acceptLink(linkFor(t));
      await t.svc[next]();
      slow.release();
      await done;
      expect(await t.svc.status()).toEqual({ signedIn: false });
    }
  });

  it('says a meeting runs when one started while the server answered', async () => {
    const slow = slowToken();
    let meeting = false;
    const t = setup({ fetch: slow.fetch, meetingActive: () => meeting });
    await t.svc.startSignIn();
    const done = t.svc.acceptLink(linkFor(t));
    meeting = true;
    slow.release();
    await done;
    expect(await t.svc.status()).toEqual({ signedIn: false, signInFailed: 'meeting-running' });
  });

  it('is forgotten by a sign-out, and never hides a session that is stored', async () => {
    const t = setup({ fetch: offline });
    await t.svc.startSignIn();
    await t.svc.acceptLink(linkFor(t));
    await t.deps.writeToken('old-tok');
    expect(await t.svc.status()).toEqual({ signedIn: true, unavailable: 'unreadable' });
    await t.svc.signOut();
    expect(await t.svc.status()).toEqual({ signedIn: false });
  });
});

describe('a code the server never finishes redeeming', () => {
  const open: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const close of open.splice(0)) await close();
  });

  /** A real server on 127.0.0.1, asked with the real fetch: each /app/token request is answered by the next of `replies`. */
  async function serverThat(...replies: Array<(res: ServerResponse) => void>): Promise<string> {
    const server = createServer((req, res) => {
      req.resume();
      if (req.url === '/app/token') replies.shift()?.(res);
      else res.writeHead(204).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    open.push(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    );
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  const silent = (): void => undefined;
  const halfAnswer = (res: ServerResponse): void => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write('{"token":"half-');
  };
  const answer = (res: ServerResponse): void => {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ token: 'session-tok' }));
  };

  it.each([
    ['sends nothing', silent],
    ['stops in the middle of its answer', halfAnswer],
  ])('ends as a server failure when the server %s, stores nothing, and a new sign-in works', async (_what, reply) => {
    const origin = await serverThat(reply, answer);
    const t = setup({ host: () => origin, fetch, redeemTimeoutMs: 200 });
    await t.svc.startSignIn();
    expect(await t.svc.acceptPastedCode(CODE)).toEqual({ ok: false, reason: 'server' });
    expect(t.token()).toBeNull();
    expect(t.deps.onChange).not.toHaveBeenCalled();
    await t.svc.startSignIn();
    expect(await t.svc.acceptPastedCode(CODE)).toEqual({ ok: true });
    expect(t.token()).toBe('session-tok');
  });

  it('ends for a link from the browser too', async () => {
    const origin = await serverThat(silent);
    const t = setup({ host: () => origin, fetch, redeemTimeoutMs: 200 });
    await t.svc.startSignIn();
    await t.svc.acceptLink(`howdunnit://signed-in?code=${CODE}&state=${t.stateOf()}`);
    expect(t.token()).toBeNull();
  });

  it('gives up by itself, with no time named by the caller', async () => {
    const limit = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort());
    try {
      const origin = await serverThat(silent);
      const t = setup({ host: () => origin, fetch });
      await t.svc.startSignIn();
      expect(await t.svc.acceptPastedCode(CODE)).toEqual({ ok: false, reason: 'server' });
      expect(limit).toHaveBeenCalledWith(REDEEM_TIMEOUT_MS);
    } finally {
      limit.mockRestore();
    }
  });
});
