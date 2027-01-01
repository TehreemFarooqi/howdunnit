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
      used: { meetingMinutes: 0 },
    });
    server.setUsage({ meetingMinutes: 7 });
    server.setLimits({ projects: 3 });
    expect(await get()).toMatchObject({ limits: { projects: 3 }, used: { meetingMinutes: 7 } });
  });

  it('a payment made on the website pays for the account with a subscription behind the plan, and no plan or checkout route is served', async () => {
    server = await startFakeAccountServer('a@b.test', 'pending');
    const account = async () =>
      (await fetch(`${server!.url}/app/account`, { headers: { 'x-api-key': server!.token } })).json();
    expect(await account()).toMatchObject({ status: 'pending', plan: null, billing: null });
    server.pay('starter', 'month');
    expect(await account()).toMatchObject({
      status: 'active',
      plan: { id: 'starter', name: 'Starter' },
      billing: { period: 'month', status: 'active', endsAt: null },
    });
    server.pay();
    expect(await account()).toMatchObject({
      plan: { id: 'pro' },
      limits: { projects: 5 },
      billing: { period: 'year' },
    });
    const opts = { method: 'POST', headers: { 'x-api-key': server.token } };
    for (const path of ['/app/plans', '/app/checkout', '/app/billing'])
      expect((await fetch(`${server.url}${path}`, opts)).status).toBe(404);
  });

  it('states a next month and a renewal that are still ahead', async () => {
    server = await startFakeAccountServer();
    server.pay();
    const read = (await (
      await fetch(`${server.url}/app/account`, { headers: { 'x-api-key': server.token } })
    ).json()) as { resetsAt: string; billing: { renewsAt: string } };
    expect(Date.parse(read.resetsAt)).toBeGreaterThan(Date.now());
    expect(Date.parse(read.billing.renewsAt)).toBeGreaterThan(Date.now());
  });

  it('answers a message request with a plan refusal when told to', async () => {
    server = await startFakeAccountServer();
    server.setMessagesRefusal('allowance_used');
    const r = await fetch(`${server.url}/v1/messages`, {
      method: 'POST',
      headers: { 'x-api-key': server.token },
      body: '{}',
    });
    expect(r.status).toBe(402);
    expect(await r.json()).toEqual({ type: 'error', error: { type: 'allowance_used' } });
  });

  it('refuses listening for used-up answers with the status the real server gives', async () => {
    server = await startFakeAccountServer();
    server.setListenRefusal('answers_used');
    const r = await fetch(`${server.url}/listen/token`, {
      method: 'POST',
      headers: { 'x-api-key': server.token },
      body: '{}',
    });
    expect(r.status).toBe(402);
  });
});
