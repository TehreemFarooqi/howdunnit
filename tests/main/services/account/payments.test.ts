import { describe, expect, it, vi } from 'vitest';
import {
  fetchPlans,
  openBilling,
  PaymentError,
  startCheckout,
  type PaymentsDeps,
} from '../../../../src/main/services/account/payments';

const HOST = 'https://api.example.test';
const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const refusal = (status: number, code: string): Response =>
  json(status, { type: 'error', error: { type: code, message: 'x' } });

function deps(reply: () => Response | Promise<Response>, token: string | null = 'tok-1') {
  const fetch = vi.fn(async () => reply());
  const opened: string[] = [];
  const d: PaymentsDeps = {
    host: () => HOST,
    readToken: () => token,
    fetch: fetch as never,
    openExternal: async (url) => void opened.push(url),
    timeoutMs: 1000,
  };
  return { d, fetch, opened };
}
const call = (fetch: ReturnType<typeof deps>['fetch']) => {
  const [url, init] = fetch.mock.calls[0] as unknown as [string | URL, RequestInit];
  return { url: String(url), init };
};
const reason = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof PaymentError) return e.reason;
    throw e;
  }
  throw new Error('did not fail');
};

const plansBody = {
  currency: 'USD',
  plans: [
    {
      id: 'starter',
      name: 'Starter',
      limits: { meetingMinutes: 240, typedQuestions: 500, newPages: 30, pageUpdates: 60, projects: 2 },
      prices: { month: 2400, year: 22800 },
    },
    {
      id: 'pro',
      name: 'Pro',
      limits: { meetingMinutes: 600, typedQuestions: 1500, newPages: 90, pageUpdates: 180, projects: 5 },
      prices: { month: 5900, year: null },
    },
  ],
};

describe('reading the plans', () => {
  it('asks the server with the account credential and returns what it said', async () => {
    const { d, fetch } = deps(() => json(200, plansBody));
    expect(await fetchPlans(d)).toEqual(plansBody);
    const { url, init } = call(fetch);
    expect(url).toBe(`${HOST}/app/plans`);
    expect(init.method ?? 'GET').toBe('GET');
    expect(init.headers).toEqual({ 'x-api-key': 'tok-1' });
    expect(init.redirect).toBe('error');
  });

  it('refuses a reply of the wrong shape as unreachable, never passing its text on', async () => {
    for (const bad of [{ plans: 'x' }, { currency: 'USD', plans: [{ id: 'a' }] }, [], 'text']) {
      const { d } = deps(() => json(200, bad));
      expect(await reason(fetchPlans(d))).toBe('unreachable');
    }
    const { d } = deps(() => new Response('<html>', { status: 200 }));
    expect(await reason(fetchPlans(d))).toBe('unreachable');
  });

  it('is not_signed_in without a stored credential, and sends nothing', async () => {
    const { d, fetch } = deps(() => json(200, plansBody), null);
    expect(await reason(fetchPlans(d))).toBe('not_signed_in');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reports the server code of a refusal, and unreachable for a network failure', async () => {
    expect(await reason(fetchPlans(deps(() => refusal(401, 'not_signed_in')).d))).toBe('not_signed_in');
    expect(
      await reason(
        fetchPlans(
          deps(() => {
            throw new TypeError('fetch failed');
          }).d,
        ),
      ),
    ).toBe('unreachable');
  });
});

describe('starting a checkout', () => {
  const ok = () => json(200, { url: 'https://checkout.creem.io/pay/abc' });

  it('posts exactly the plan and the period, then opens the address the server returned', async () => {
    const { d, fetch, opened } = deps(ok);
    await startCheckout(d, { plan: 'pro', period: 'year' });
    const { url, init } = call(fetch);
    expect(url).toBe(`${HOST}/app/checkout`);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'content-type': 'application/json', 'x-api-key': 'tok-1' });
    expect(JSON.parse(init.body as string)).toEqual({ plan: 'pro', period: 'year' });
    expect(opened).toEqual(['https://checkout.creem.io/pay/abc']);
  });

  it.each([
    'http://checkout.creem.io/pay/abc',
    'https://creem.io.evil.example/pay',
    'https://evil.example/',
    'file:///C:/x',
  ])('opens nothing when the server names %s', async (url) => {
    const { d, opened } = deps(() => json(200, { url }));
    expect(await reason(startCheckout(d, { plan: 'pro', period: 'month' }))).toBe('payments_unavailable');
    expect(opened).toEqual([]);
  });

  it('opens nothing when the reply has no address', async () => {
    const { d, opened } = deps(() => json(200, {}));
    expect(await reason(startCheckout(d, { plan: 'pro', period: 'month' }))).toBe('payments_unavailable');
    expect(opened).toEqual([]);
  });

  it.each([
    [409, 'already_subscribed'],
    [403, 'account_stopped'],
    [429, 'rate_limited'],
    [400, 'request_not_allowed'],
    [502, 'payments_unavailable'],
    [503, 'payments_unavailable'],
  ])('a %i with code %s is reported with that code and opens nothing', async (status, code) => {
    const { d, opened } = deps(() => refusal(status, code));
    expect(await reason(startCheckout(d, { plan: 'pro', period: 'month' }))).toBe(code);
    expect(opened).toEqual([]);
  });

  it('a server error with no code is unreachable', async () => {
    const { d } = deps(() => new Response('boom', { status: 500 }));
    expect(await reason(startCheckout(d, { plan: 'pro', period: 'month' }))).toBe('unreachable');
  });

  it('is not_signed_in without a stored credential', async () => {
    const { d, fetch } = deps(ok, null);
    expect(await reason(startCheckout(d, { plan: 'pro', period: 'month' }))).toBe('not_signed_in');
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('opening the billing page', () => {
  it('posts nothing to the server, then opens the portal address it returned', async () => {
    const { d, fetch, opened } = deps(() => json(200, { url: 'https://www.creem.io/portal/xyz' }));
    await openBilling(d);
    const { url, init } = call(fetch);
    expect(url).toBe(`${HOST}/app/billing`);
    expect(init.method).toBe('POST');
    expect(init.body).toBeUndefined();
    expect(opened).toEqual(['https://www.creem.io/portal/xyz']);
  });

  it('a portal address off creem.io is never opened', async () => {
    const { d, opened } = deps(() => json(200, { url: 'https://evil.example/portal' }));
    expect(await reason(openBilling(d))).toBe('payments_unavailable');
    expect(opened).toEqual([]);
  });

  it('no subscription is reported with its code', async () => {
    expect(await reason(openBilling(deps(() => refusal(404, 'no_subscription')).d))).toBe('no_subscription');
  });
});
