import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

// A stand-in for the Howdunnit account server, for the Playwright end-to-end tests only. It listens on 127.0.0.1 on a port the system picks, or a given one,
// issues a sign-in code for a challenge the test hands it, redeems the code only for the verifier that hashes to that challenge, and answers
// /v1/messages with a fixed streamed answer that cites the first block of the first document it was sent. It records every request it gets.

export interface RecordedRequest {
  method: string;
  path: string;
  apiKey: string | undefined;
  /** The x-howdunnit-run header: which run a model request belongs to. */
  run: string | undefined;
  body: string;
  /** The connection it came in on: two requests with the same number shared one. */
  connection: number | undefined;
}

export interface FakeAccountServer {
  /** The origin the app is told (HOWDUNNIT_SERVER_URL). */
  url: string;
  /** The session token it issues, and the email its account has. */
  token: string;
  email: string;
  /** When its month starts again, and when a paid plan renews: both ahead of the time it started. */
  resetsAt: string;
  renewsAt: string;
  /** Every request it has received, in order. */
  requests: RecordedRequest[];
  /** What /app/account reports from now on. */
  setAccountStatus(status: 'active' | 'pending' | 'stopped'): void;
  /** While paused, /app/account refuses with the service-pause code, as the real server does. */
  setPaused(paused: boolean): void;
  /** The server ends the session on its own: the token is refused everywhere until a new sign-in. */
  endSession(): void;
  /** A sign-in code that /app/token accepts once, for the verifier that hashes to `challenge`. */
  mintCode(challenge: string): string;
  /** Every listening pass it issued, in order. */
  passes: string[];
  /** While set, both /listen routes refuse with this code. */
  setListenRefusal(code: string | null): void;
  /** What /app/account reports as used and as limits; each call changes only the fields given. */
  setUsage(partial: Partial<Allowance>): void;
  setLimits(partial: Partial<Allowance>): void;
  /** While set, /v1/messages refuses with this code (a plan refusal, status 402). */
  setMessagesRefusal(code: string | null): void;
  /** A payment made on the website lands now: the account becomes active on the plan (default Pro, yearly), with a subscription behind it. */
  pay(plan?: string, period?: 'month' | 'year'): void;
  /** Requests for one path. */
  to(path: string): RecordedRequest[];
  close(): Promise<void>;
}

/** What a plan allows a month, and what of it is used. */
interface Allowance {
  meetingMinutes: number;
  typedQuestions: number;
  projects: number;
}

/** The plans the fake offers, with the prices of the pricing sheet in cents (a year is the whole year's amount). */
export const FAKE_PLANS = [
  {
    id: 'starter',
    name: 'Starter',
    limits: { meetingMinutes: 240, typedQuestions: 9, projects: 2 },
    prices: { month: 2400, year: 22800 },
  },
  {
    id: 'pro',
    name: 'Pro',
    limits: { meetingMinutes: 600, typedQuestions: 18, projects: 5 },
    prices: { month: 5900, year: 58800 },
  },
  {
    id: 'power',
    name: 'Power',
    limits: { meetingMinutes: 1200, typedQuestions: 36, projects: 12 },
    prices: { month: 11900, year: 118800 },
  },
];
const sha256url = (s: string): string => createHash('sha256').update(s).digest('base64url');

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const sse = (event: string, data: unknown): string => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/** The streamed reply of the Messages API: one text block with a citation of the first block of one document sent. */
function streamAnswer(res: ServerResponse, cited: Cited): void {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  res.write(
    sse('message_start', {
      type: 'message_start',
      message: {
        id: 'msg_fake_account',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-5-5',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 1 },
      },
    }),
  );
  res.write(
    sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
  );
  res.write(
    sse('content_block_delta', {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: 'Answer through the account server.' },
    }),
  );
  res.write(
    sse('content_block_delta', {
      type: 'content_block_delta',
      index: 0,
      delta: {
        type: 'citations_delta',
        citation: {
          type: 'content_block_location',
          cited_text: 'cited',
          document_index: cited.index,
          document_title: cited.title,
          start_block_index: 0,
          end_block_index: 1,
        },
      },
    }),
  );
  res.write(sse('content_block_stop', { type: 'content_block_stop', index: 0 }));
  res.write(
    sse('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 6 },
    }),
  );
  res.end(sse('message_stop', { type: 'message_stop' }));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

interface Cited {
  index: number;
  title: string;
}

/**
 * The document of a Messages request the reply cites: the passages of the guide, which name files, or else the first one
 * sent (the overview, which is sent first and names none).
 */
function citedDocument(body: string): Cited {
  try {
    const messages = (JSON.parse(body) as { messages?: { content?: unknown }[] }).messages ?? [];
    const documents = messages.flatMap((m) =>
      Array.isArray(m.content)
        ? (m.content as { type?: string; title?: string }[]).filter((b) => b.type === 'document')
        : [],
    );
    const index = Math.max(
      0,
      documents.findIndex((d) => d.title === 'Explanations that fit the question'),
    );
    return { index, title: documents[index]?.title ?? '' };
  } catch {
    return { index: 0, title: '' }; // not JSON: nothing to cite
  }
}

/** The body of POST /app/feedback as the real server reads it: exactly seven fields, each within its limits. */
function validFeedback(body: string): boolean {
  try {
    const b = JSON.parse(body) as Record<string, unknown>;
    return (
      Object.keys(b).sort().join() ===
        'answerId,answer,answeredAt,model,notFound,question,rating'.split(',').sort().join() &&
      typeof b.answerId === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(b.answerId) &&
      (b.rating === 'up' || b.rating === 'down') &&
      typeof b.question === 'string' &&
      b.question.length >= 1 &&
      b.question.length <= 4000 &&
      typeof b.answer === 'string' &&
      b.answer.length <= 20000 &&
      typeof b.notFound === 'boolean' &&
      typeof b.model === 'string' &&
      /^[A-Za-z0-9._:-]{1,100}$/.test(b.model) &&
      Number.isInteger(b.answeredAt)
    );
  } catch {
    return false;
  }
}

export async function startFakeAccountServer(
  email = 'person@example.test',
  initialStatus: 'active' | 'pending' | 'stopped' = 'active',
  fixedPort = 0, // 0: a port the system picks. A packed app has its server's address built in.
): Promise<FakeAccountServer> {
  let accountStatus = initialStatus;
  const ahead = (days: number): string => new Date(Date.now() + days * 86_400_000).toISOString();
  const resetsAt = ahead(14);
  const renewsAt = ahead(27);
  let paused = false;
  const token = `fake-session-${randomBytes(12).toString('hex')}`;
  const codes = new Map<string, string>(); // code -> challenge
  const requests: RecordedRequest[] = [];
  let revoked = false;
  const passes: string[] = [];
  let listenRefusal: string | null = null;
  let messagesRefusal: string | null = null;
  const limits: Allowance = { meetingMinutes: 240, typedQuestions: 9, projects: 2 };
  const used: Allowance = { meetingMinutes: 0, typedQuestions: 0, projects: 0 };
  /** The plan and subscription of an account that paid. */
  let paid: { plan: (typeof FAKE_PLANS)[number]; period: 'month' | 'year' } | null = null;
  const pay = (planId = 'pro', period: 'month' | 'year' = 'year'): void => {
    const plan = FAKE_PLANS.find((p) => p.id === planId);
    if (!plan) throw new Error(`no fake plan ${planId}`);
    paid = { plan, period };
    accountStatus = 'active';
    Object.assign(limits, paid.plan.limits);
  };

  const server: Server = createServer((req, res) => {
    void (async () => {
      const body = await readBody(req);
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const apiKey = req.headers['x-api-key'];
      requests.push({
        method: req.method ?? '',
        path: url.pathname,
        apiKey: typeof apiKey === 'string' ? apiKey : undefined,
        run: typeof req.headers['x-howdunnit-run'] === 'string' ? req.headers['x-howdunnit-run'] : undefined,
        body,
        connection: req.socket.remotePort,
      });
      const authed = apiKey === token && !revoked;

      if (req.method === 'GET' && url.pathname === '/app/sign-in') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('sign-in page');
        return;
      }
      if (req.method === 'POST' && url.pathname === '/app/token') {
        let parsed: { code?: unknown; verifier?: unknown } = {};
        try {
          parsed = JSON.parse(body) as typeof parsed;
        } catch {
          // refused below
        }
        const challenge = typeof parsed.code === 'string' ? codes.get(parsed.code) : undefined;
        if (
          Object.keys(parsed).sort().join() !== 'code,verifier' ||
          typeof parsed.verifier !== 'string' ||
          challenge === undefined ||
          sha256url(parsed.verifier) !== challenge
        ) {
          send(res, 400, { error: 'invalid_grant' });
          return;
        }
        codes.delete(parsed.code as string); // a code redeems once
        revoked = false;
        send(res, 200, { token });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/app/account') {
        if (!authed) return send(res, 401, { error: 'unauthorized' });
        if (paused) return send(res, 403, { type: 'error', error: { type: 'hosted_paused', message: 'paused' } });
        const funded = accountStatus === 'active';
        send(res, 200, {
          email,
          status: accountStatus,
          plan: funded ? { id: paid?.plan.id ?? 'starter', name: paid?.plan.name ?? 'Starter' } : null,
          limits: funded ? limits : null,
          used,
          projectWorkUsed: false,
          answersUsedUp: false,
          resetsAt,
          billing: paid ? { period: paid.period, status: 'active', renewsAt, endsAt: null } : null,
        });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/app/sign-out') {
        if (!authed) return send(res, 401, { error: 'unauthorized' });
        revoked = true;
        send(res, 200, {});
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/models') {
        if (!authed) return send(res, 401, { error: 'unauthorized' });
        send(res, 200, {
          data: [
            { id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5' },
            { id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5' },
          ],
        });
        return;
      }
      if (req.method === 'POST' && (url.pathname === '/listen/token' || url.pathname === '/listen/minute')) {
        if (!authed) return send(res, 401, { type: 'error', error: { type: 'not_signed_in', message: 'no' } });
        if (listenRefusal !== null) {
          const status = ['allowance_used', 'answers_used'].includes(listenRefusal)
            ? 402
            : listenRefusal === 'request_not_allowed'
              ? 400
              : listenRefusal === 'meeting_elsewhere'
                ? 409
                : 403;
          return send(res, status, { type: 'error', error: { type: listenRefusal, message: 'refused' } });
        }
        if (url.pathname === '/listen/minute') {
          res.writeHead(204);
          res.end();
          return;
        }
        const pass = `fake-pass-${randomBytes(16).toString('hex')}`;
        passes.push(pass);
        return send(res, 200, { token: pass, expiresIn: 30, tag: 'fake_tag', sessionId: randomUUID() });
      }
      if (req.method === 'POST' && url.pathname === '/app/feedback') {
        if (!authed) return send(res, 401, { error: 'unauthorized' });
        if (!validFeedback(body)) return send(res, 400, { type: 'error', error: { type: 'request_not_allowed' } });
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.method === 'POST' && (url.pathname === '/app/run' || url.pathname === '/app/project/remove')) {
        if (!authed) return send(res, 401, { error: 'unauthorized' });
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v1/messages') {
        if (!authed) return send(res, 401, { type: 'error', error: { type: 'authentication_error', message: 'no' } });
        if (messagesRefusal !== null) return send(res, 402, { type: 'error', error: { type: messagesRefusal } });
        streamAnswer(res, citedDocument(body));
        return;
      }
      send(res, 404, { error: 'not found' });
    })().catch(() => {
      if (!res.headersSent) send(res, 500, { error: 'fake server failure' });
      else res.end();
    });
  });

  // The real server keeps an idle connection open for minutes and does not say so to the client. Node would say it (`Keep-Alive: timeout`);
  // it leaves that out when the reply names its `connection` itself.
  server.keepAliveTimeout = 60_000;
  server.prependListener('request', (_req, res: ServerResponse) => res.setHeader('connection', 'keep-alive'));

  await new Promise<void>((resolve) => server.listen(fixedPort, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    token,
    email,
    resetsAt,
    renewsAt,
    requests,
    passes,
    setListenRefusal(code) {
      listenRefusal = code;
    },
    setUsage(partial) {
      Object.assign(used, partial);
    },
    setLimits(partial) {
      Object.assign(limits, partial);
    },
    setMessagesRefusal(code) {
      messagesRefusal = code;
    },
    pay,
    setAccountStatus(status) {
      accountStatus = status;
    },
    setPaused(on) {
      paused = on;
    },
    endSession() {
      revoked = true;
    },
    mintCode(challenge) {
      const code = randomBytes(16).toString('hex'); // 32 letters and digits, the shape the app accepts
      codes.set(code, challenge);
      return code;
    },
    to: (path) => requests.filter((r) => r.path === path),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
