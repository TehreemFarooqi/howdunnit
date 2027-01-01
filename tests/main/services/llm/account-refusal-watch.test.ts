import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountService } from '../../../../src/main/services/account/account-service';
import { noteAccountResponse, onAccountSessionRefused } from '../../../../src/main/services/llm/account-refusal-watch';
import { noRedirectFetch } from '../../../../src/main/services/llm/no-redirect-fetch';

afterEach(() => {
  onAccountSessionRefused(null);
  vi.unstubAllGlobals();
});

const body = (type: string): string => JSON.stringify({ type: 'error', error: { type, message: 'x' } });

const acct = (status: string) => ({
  email: 'a@b.c',
  status,
  plan: null,
  limits: null,
  used: { meetingMinutes: 0, typedQuestions: 0, projects: 0 },
  projectWorkUsed: false,
  answersUsedUp: false,
  resetsAt: '2027-01-01T00:00:00.000Z',
});

describe('a request through the account that the server refuses as signed out', () => {
  it('tells the watcher on a 401', async () => {
    const seen = vi.fn();
    onAccountSessionRefused(seen);
    await noteAccountResponse(new Response(body('not_signed_in'), { status: 401 }));
    expect(seen).toHaveBeenCalledOnce();
  });

  it('tells the watcher on a not_signed_in code under another status', async () => {
    const seen = vi.fn();
    onAccountSessionRefused(seen);
    await noteAccountResponse(new Response(body('not_signed_in'), { status: 403 }));
    expect(seen).toHaveBeenCalledOnce();
  });

  it('tells the watcher when the account was stopped or paused, so the screens can say so', async () => {
    const seen = vi.fn();
    onAccountSessionRefused(seen);
    await noteAccountResponse(new Response(body('account_stopped'), { status: 403 }));
    await noteAccountResponse(new Response(body('hosted_paused'), { status: 503 }));
    expect(seen).toHaveBeenCalledTimes(2);
  });

  it('says nothing for other refusals, for success, or when nobody watches', async () => {
    const seen = vi.fn();
    onAccountSessionRefused(seen);
    await noteAccountResponse(new Response(body('rate_limited'), { status: 429 }));
    await noteAccountResponse(new Response('{}', { status: 200 }));
    expect(seen).not.toHaveBeenCalled();
    onAccountSessionRefused(null);
    await expect(noteAccountResponse(new Response('', { status: 401 }))).resolves.toBeUndefined();
  });

  it('is seen by the fetch every account request goes through, which still returns the whole response', async () => {
    const seen = vi.fn();
    onAccountSessionRefused(seen);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(body('not_signed_in'), { status: 401 })),
    );
    const res = await noRedirectFetch('https://example.test/x');
    expect(seen).toHaveBeenCalledOnce();
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { type: 'not_signed_in' } });
  });
});

describe('AccountService.recheckAfterRefusal', () => {
  function service(fetchImpl: () => Promise<Response>) {
    let token: string | null = 'tok';
    const onChange = vi.fn();
    const fetch = vi.fn(fetchImpl);
    const s = new AccountService({
      openExternal: async () => undefined,
      fetch: fetch as unknown as typeof globalThis.fetch,
      now: () => 1,
      host: () => 'https://acct.example',
      readToken: () => token,
      writeToken: async (t) => {
        token = t;
      },
      clearToken: async () => {
        token = null;
      },
      meetingActive: () => false,
      onChange,
    });
    return { s, fetch, onChange, token: () => token };
  }

  it('rereads the account once for a burst of refusals, which clears a session the server ended and tells the pages', async () => {
    const t = service(async () => new Response('{}', { status: 401 }));
    await Promise.all([t.s.recheckAfterRefusal(), t.s.recheckAfterRefusal(), t.s.recheckAfterRefusal()]);
    expect(t.fetch).toHaveBeenCalledOnce();
    expect(t.token()).toBeNull();
    expect(t.onChange).toHaveBeenCalledOnce();
  });

  it('tells the pages when the reread finds the account stopped or paused, and keeps the session', async () => {
    const stopped = service(async () => new Response(JSON.stringify(acct('stopped'))));
    await stopped.s.recheckAfterRefusal();
    expect(stopped.onChange).toHaveBeenCalledOnce();
    expect(stopped.token()).toBe('tok');
    const paused = service(
      async () => new Response(JSON.stringify({ type: 'error', error: { type: 'hosted_paused' } }), { status: 503 }),
    );
    await paused.s.recheckAfterRefusal();
    expect(paused.onChange).toHaveBeenCalledOnce();
    expect(paused.token()).toBe('tok');
  });

  it('keeps a session the server still accepts, and tells nobody', async () => {
    const t = service(async () => new Response(JSON.stringify(acct('active'))));
    await t.s.recheckAfterRefusal();
    expect(t.token()).toBe('tok');
    expect(t.onChange).not.toHaveBeenCalled();
  });
});
