import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false }, safeStorage: {} }));

import { ACCOUNT_SENTENCES, accountReasonOf } from '../../../../src/shared/account-reasons';
import { anthropicProvider, howdunnitProvider } from '../../../../src/main/services/llm/anthropic';
import { runAgent } from '../../../../src/main/services/llm/ai-sdk';

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.ANTHROPIC_BASE_URL;
});

function recordFetch(status = 401): Request[] {
  const seen: Request[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push(new Request(input, init));
    return new Response('{"type":"error","error":{"type":"not_signed_in","message":"x"}}', { status });
  });
  return seen;
}

/** A local HTTP server on a free port, counting the requests it receives. */
async function listen(onRequest: (req: IncomingMessage, res: ServerResponse) => void) {
  let hits = 0;
  const server = createServer((req, res) => {
    hits += 1;
    onRequest(req, res);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    get hits() {
      return hits;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

const REQ = {
  model: 'claude-haiku-5-5',
  maxTokens: 60,
  system: [],
  messages: [{ role: 'user', content: 'q' }],
} as never;

async function drain(events: AsyncIterable<unknown>): Promise<void> {
  for await (const _ of events) void _;
}

const agent = (over: Record<string, unknown>) =>
  runAgent({
    provider: 'howdunnit',
    capabilities: howdunnitProvider.capabilities,
    apiKey: 'session-tok',
    model: 'claude-sonnet-5-5',
    instructions: 'x',
    messages: [{ role: 'user', content: 'hi' }],
    tools: {},
    maxSteps: 1,
    maxRetries: 0,
    ...over,
  } as never);

describe('the account vendor', () => {
  it('sends the session token as x-api-key to the account host only (native SDK)', async () => {
    const seen = recordFetch();
    const events = howdunnitProvider.stream(REQ, {
      apiKey: 'session-tok',
      baseURL: 'https://api.howdunnit.com',
      signal: new AbortController().signal,
      maxRetries: 0,
    });
    await expect(drain(events)).rejects.toThrow();
    expect(seen).toHaveLength(1);
    expect(new URL(seen[0].url).origin).toBe('https://api.howdunnit.com');
    expect(seen[0].headers.get('x-api-key')).toBe('session-tok');
    expect(seen[0].headers.get('authorization')).toBeNull();
  });

  it('does not follow a redirect with the token, on either SDK path', async () => {
    // The first server answers 307 to the second. The second must never see a request.
    const target = await listen((_req, res) => res.end('{}'));
    const first = await listen((_req, res) => res.writeHead(307, { location: `${target.url}/v1/messages` }).end());
    try {
      await expect(
        drain(
          howdunnitProvider.stream(REQ, {
            apiKey: 'session-tok',
            baseURL: first.url,
            signal: new AbortController().signal,
            maxRetries: 0,
          }),
        ),
      ).rejects.toThrow();
      const afterNative = first.hits;
      expect(afterNative).toBeGreaterThanOrEqual(1);
      await agent({ baseURL: first.url }).catch(() => undefined);
      expect(first.hits).toBeGreaterThan(afterNative);
      expect(target.hits).toBe(0);
    } finally {
      await Promise.all([first.close(), target.close()]);
    }
  });

  it('refuses to send anything when the context names no account server', async () => {
    const seen = recordFetch();
    const events = howdunnitProvider.stream(REQ, {
      apiKey: 'session-tok',
      signal: new AbortController().signal,
      maxRetries: 0,
    });
    await expect(drain(events)).rejects.toThrow('The account server address is missing.');
    expect(seen).toHaveLength(0);
  });

  it('lists models without a request when there is no token', async () => {
    const seen = recordFetch(200);
    const models = await howdunnitProvider.listModels({
      apiKey: null,
      baseURL: 'https://api.howdunnit.com',
    });
    expect(models.map((m) => m.id)).toContain('claude-sonnet-5-5');
    expect(seen).toHaveLength(0);
  });

  it('sends the notes build to the account host only (AI SDK)', async () => {
    const seen = recordFetch();
    await agent({
      baseURL: 'https://api.howdunnit.com',
      tools: { echo: { description: 'e', inputSchema: z.object({ w: z.string() }), execute: async () => 'ok' } },
    }).catch(() => undefined);
    expect(seen.length).toBeGreaterThan(0);
    for (const r of seen) expect(new URL(r.url).origin).toBe('https://api.howdunnit.com');
    expect(seen[0].url).toContain('/v1/messages');
    expect(seen[0].headers.get('x-api-key')).toBe('session-tok');
    expect(seen[0].headers.get('authorization')).toBeNull();
  });

  it('refuses a call with no token before any request', async () => {
    const server = await listen((_req, res) => res.end('{}'));
    try {
      const refused = await drain(
        howdunnitProvider.stream(REQ, { apiKey: null, baseURL: server.url, signal: new AbortController().signal }),
      ).then(
        () => null,
        (e: unknown) => e,
      );
      expect(accountReasonOf(refused)).toBe('not_signed_in');
      await agent({ apiKey: null, baseURL: server.url }).catch(() => undefined);
      expect(server.hits).toBe(0);
    } finally {
      await server.close();
    }
  });

  it('refuses the notes build when the context names no account server', async () => {
    const seen = recordFetch();
    await expect(agent({})).rejects.toThrow();
    expect(seen).toHaveLength(0);
  });

  it('a refused connection test gives the sentence of the code the server sent, not "not signed in" for every refusal', async () => {
    const refuse = (status: number, type: string | null) =>
      vi.stubGlobal('fetch', async () =>
        type === null
          ? new Response('', { status })
          : new Response(JSON.stringify({ type: 'error', error: { type, message: 'm' } }), { status }),
      );
    const ctx = { apiKey: 'session-tok', baseURL: 'https://api.howdunnit.com' };
    refuse(403, 'hosted_paused');
    expect(await howdunnitProvider.verify(ctx)).toEqual({ ok: false, message: ACCOUNT_SENTENCES.hosted_paused });
    refuse(403, 'account_stopped');
    expect(await howdunnitProvider.verify(ctx)).toEqual({ ok: false, message: ACCOUNT_SENTENCES.account_stopped });
    refuse(401, 'not_signed_in');
    expect(await howdunnitProvider.verify(ctx)).toEqual({ ok: false, message: ACCOUNT_SENTENCES.not_signed_in });
    refuse(403, null);
    expect(await howdunnitProvider.verify(ctx)).toEqual({ ok: false, message: 'HTTP 403' });
    refuse(500, 'overloaded_error');
    expect(await howdunnitProvider.verify(ctx)).toEqual({ ok: false, message: 'HTTP 500' });
  });

  it('leaves the Anthropic provider pinned to Anthropic even with ANTHROPIC_BASE_URL set', async () => {
    process.env.ANTHROPIC_BASE_URL = 'https://env.leak.test';
    const seen = recordFetch();
    await anthropicProvider.verify({ apiKey: 'k' });
    expect(new URL(seen[0].url).origin).toBe('https://api.anthropic.com');
  });

  it('ignores a context address for Anthropic', async () => {
    const seen = recordFetch();
    await anthropicProvider.verify({
      apiKey: 'k',
      baseURL: 'https://other.test',
    });
    expect(new URL(seen[0].url).origin).toBe('https://api.anthropic.com');
  });
});
