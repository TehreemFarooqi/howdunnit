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
});
