import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { startFakeAccountServer, type FakeAccountServer } from './fake-account-server';

const challengeOf = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url');

describe('the fake account server', () => {
  let server: FakeAccountServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  const redeem = (s: FakeAccountServer, body: unknown): Promise<Response> =>
    fetch(`${s.url}/app/token`, { method: 'POST', body: JSON.stringify(body) });

  it('redeems a code once, and only for the verifier that hashes to the challenge it was minted for', async () => {
    server = await startFakeAccountServer();
    const code = server.mintCode(challengeOf('right-verifier'));
    expect((await redeem(server, { code, verifier: 'wrong-verifier' })).status).toBe(400);
    expect((await redeem(server, { code, verifier: 'right-verifier', extra: 1 })).status).toBe(400);
    const ok = await redeem(server, { code, verifier: 'right-verifier' });
    expect(await ok.json()).toEqual({ token: server.token });
    expect((await redeem(server, { code, verifier: 'right-verifier' })).status).toBe(400); // used
  });

  it('answers the account and message calls only for the token it issued, and records every request', async () => {
    server = await startFakeAccountServer();
    expect((await fetch(`${server.url}/app/account`)).status).toBe(401);
    expect((await fetch(`${server.url}/app/account`, { headers: { 'x-api-key': 'other' } })).status).toBe(401);
    const ok = await fetch(`${server.url}/app/account`, { headers: { 'x-api-key': server.token } });
    expect(await ok.json()).toMatchObject({ email: server.email, status: 'active' });
    expect((await fetch(`${server.url}/v1/messages`, { method: 'POST', body: '{}' })).status).toBe(401);
    expect(server.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /app/account',
      'GET /app/account',
      'GET /app/account',
      'POST /v1/messages',
    ]);
  });

  it('describes the plan, limits and usage, and lets a test change them', async () => {
    server = await startFakeAccountServer();
    const get = async () =>
      (await fetch(`${server!.url}/app/account`, { headers: { 'x-api-key': server!.token } })).json();
    expect(await get()).toMatchObject({
      status: 'active',
      plan: { id: 'starter', name: 'Starter' },
      limits: { projects: 2 },
      used: { typedQuestions: 0 },
    });
    server.setUsage({ typedQuestions: 7 });
    server.setLimits({ projects: 3 });
    expect(await get()).toMatchObject({ limits: { projects: 3 }, used: { typedQuestions: 7 } });
  });

  describe('plans, checkout and billing', () => {
    const asApp = (s: FakeAccountServer, path: string, body?: unknown): Promise<Response> =>
      fetch(`${s.url}${path}`, {
        method: body === undefined && path === '/app/plans' ? 'GET' : 'POST',
        headers: { 'x-api-key': s.token, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const account = async (s: FakeAccountServer) =>
      (await fetch(`${s.url}/app/account`, { headers: { 'x-api-key': s.token } })).json();

    it('offers three plans with their prices, and only to the session it issued', async () => {
      server = await startFakeAccountServer();
      expect((await fetch(`${server.url}/app/plans`)).status).toBe(401);
      const list = (await (await asApp(server, '/app/plans')).json()) as { currency: string; plans: { id: string }[] };
      expect(list.currency).toBe('USD');
      expect(list.plans.map((p) => p.id)).toEqual(['starter', 'pro', 'power']);
    });

    it('a checkout for a plan and period pays for the account at once, with a subscription behind the plan', async () => {
      server = await startFakeAccountServer('a@b.test', 'pending');
      expect(await account(server)).toMatchObject({ status: 'pending', plan: null, billing: null });
      const res = await asApp(server, '/app/checkout', { plan: 'pro', period: 'year' });
      expect(((await res.json()) as { url: string }).url).toMatch(/^https:\/\/checkout\.creem\.io\//);
      expect(await account(server)).toMatchObject({
        status: 'active',
        plan: { id: 'pro', name: 'Pro' },
        limits: { projects: 5 },
        billing: { period: 'year', status: 'active', endsAt: null },
      });
    });

    it('with auto-pay off the account stays pending until the payment lands', async () => {
      server = await startFakeAccountServer('a@b.test', 'pending');
      server.setAutoPay(false);
      await asApp(server, '/app/checkout', { plan: 'starter', period: 'month' });
      expect(await account(server)).toMatchObject({ status: 'pending', plan: null });
      server.pay();
      expect(await account(server)).toMatchObject({ status: 'active', plan: { id: 'starter' } });
    });

    it('refuses a body that is not exactly a known plan and a period, and a refusal it was told to give', async () => {
      server = await startFakeAccountServer('a@b.test', 'pending');
      for (const bad of [
        {},
        { plan: 'pro' },
        { plan: 'nope', period: 'month' },
        { plan: 'pro', period: 'week' },
        { plan: 'pro', period: 'month', x: 1 },
      ])
        expect((await asApp(server, '/app/checkout', bad)).status).toBe(400);
      server.setCheckoutRefusal('already_subscribed');
      const r = await asApp(server, '/app/checkout', { plan: 'pro', period: 'month' });
      expect(r.status).toBe(409);
      expect(await r.json()).toMatchObject({ error: { type: 'already_subscribed' } });
      expect(await account(server)).toMatchObject({ status: 'pending' });
    });

    it('opens the billing page only for an account that paid', async () => {
      server = await startFakeAccountServer('a@b.test', 'pending');
      expect((await asApp(server, '/app/billing')).status).toBe(404);
      await asApp(server, '/app/checkout', { plan: 'pro', period: 'month' });
      const r = await asApp(server, '/app/billing');
      expect(((await r.json()) as { url: string }).url).toMatch(/^https:\/\/www\.creem\.io\//);
    });
  });

  it('answers a message request with a plan refusal when told to', async () => {
    server = await startFakeAccountServer();
    server.setMessagesRefusal('typed_questions_used');
    const r = await fetch(`${server.url}/v1/messages`, {
      method: 'POST',
      headers: { 'x-api-key': server.token },
      body: '{}',
    });
    expect(r.status).toBe(402);
    expect(await r.json()).toEqual({ type: 'error', error: { type: 'typed_questions_used' } });
  });
});
