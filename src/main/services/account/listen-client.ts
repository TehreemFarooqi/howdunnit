import { z } from 'zod';
import { LOWER_UUID } from '../../../shared/account-listening';
import { ListenRefusal, listenReasonOfBody, type ListenReason } from '../../../shared/account-reasons';
import type { SourceName } from '../../../shared/audio';
import { accountHost } from '../config/account-host';
import { noRedirectFetch } from '../llm/no-redirect-fetch';
import { readAccountToken } from './account-token';

// Listening through the account: a pass for each audio stream, and a report once a minute per open stream. Main only. Every request goes
// through noRedirectFetch, so a refusal as signed out, stopped or paused has the account state read again (account-refusal-watch.ts).
// Nothing here logs, and no error carries a reply, the pass or the credential.

export const LISTEN_TIMEOUT_MS = 8_000;

export interface ListenGrant {
  token: string;
  expiresIn: number;
  tag: string;
  sessionId: string;
}

export interface ListenClient {
  /** A pass for one stream. Rejects with a ListenRefusal (a code from the server) or Error('listen-unreachable'), `unsent` when no request reached it. */
  token(meetingId: string, stream: SourceName): Promise<ListenGrant>;
  /** One minute of an open stream: 'continue', or the code that stops listening. A report that cannot be sent keeps listening. */
  minute(sessionId: string): Promise<'continue' | ListenReason>;
}

export interface ListenClientDeps {
  origin(): string;
  credential(origin: string): string | null;
  fetch: typeof fetch;
  timeoutMs: number;
}

// Any string is a tag: the speech connection adds it to its address only when it is plain, and goes on without it otherwise.
const Grant = z.object({
  token: z.string().regex(/^[\x21-\x7e]{16,4096}$/),
  expiresIn: z.number().int().min(1).max(30),
  tag: z.string(),
  sessionId: z.string().regex(LOWER_UUID),
});

const unreachable = (): Error => new Error('listen-unreachable');

async function reasonOf(res: Response): Promise<ListenReason | null> {
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // no code in a body that is not JSON
  }
  return listenReasonOfBody(body) ?? (res.status === 401 ? 'not_signed_in' : null);
}

export function createListenClient(over: Partial<ListenClientDeps> = {}): ListenClient {
  const deps: ListenClientDeps = {
    origin: () => accountHost(),
    credential: readAccountToken,
    fetch: noRedirectFetch,
    timeoutMs: LISTEN_TIMEOUT_MS,
    ...over,
  };
  const post = (path: string, credential: string, body: unknown): Promise<Response> =>
    deps.fetch(`${deps.origin()}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': credential },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(deps.timeoutMs),
    });

  return {
    async token(meetingId, stream) {
      const credential = deps.credential(deps.origin());
      if (!credential) throw new ListenRefusal('not_signed_in');
      let res: Response;
      try {
        res = await post('/listen/token', credential, { meetingId, stream });
      } catch {
        throw Object.assign(unreachable(), { unsent: true });
      }
      if (res.status === 200) {
        let json: unknown;
        try {
          json = await res.json();
        } catch {
          throw unreachable();
        }
        const grant = Grant.safeParse(json);
        if (!grant.success) throw unreachable();
        return grant.data;
      }
      const reason = await reasonOf(res);
      if (reason) throw new ListenRefusal(reason);
      throw unreachable();
    },

    async minute(sessionId) {
      const credential = deps.credential(deps.origin());
      if (!credential) return 'not_signed_in';
      let res: Response;
      try {
        res = await post('/listen/minute', credential, { sessionId });
      } catch {
        return 'continue';
      }
      if (res.status < 400) {
        await res.body?.cancel().catch(() => {});
        return 'continue';
      }
      return (await reasonOf(res)) ?? 'continue';
    },
  };
}
