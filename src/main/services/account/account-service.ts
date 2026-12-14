import { z } from 'zod';
import { newSignIn, type PendingSignIn } from './pkce';
import { normalisePastedCode, parseHandBack } from './hand-back';

export const SIGN_IN_WINDOW_MS = 5 * 60_000;

export interface AccountDeps {
  openExternal(url: string): Promise<void>;
  fetch: typeof fetch;
  now(): number;
  host(): string;
  readToken(): string | null;
  writeToken(t: string): Promise<void>;
  clearToken(): Promise<void>;
  meetingActive(): boolean;
  onChange(): void;
}

const accountBody = z.object({
  email: z.string(),
  status: z.enum(['pending', 'active', 'stopped']),
  allowanceUsedMicros: z.number(),
  allowanceMicros: z.number(),
});
const tokenBody = z.object({ token: z.string().min(1) });

export type AccountStatus =
  | { signedIn: false }
  | {
      signedIn: true;
      email: string;
      status: 'pending' | 'active' | 'stopped';
      allowanceUsedMicros: number;
      allowanceMicros: number;
    };

export type AccountResult =
  | { ok: true }
  | { ok: false; reason: 'bad-code' | 'no-sign-in' | 'expired' | 'server' | 'meeting-running' | 'superseded' };

type Refused = Extract<AccountResult, { ok: false }>['reason'];

/** A redemption that must not take effect: its token is revoked and nothing is stored. */
class Discarded extends Error {
  constructor(readonly reason: Refused) {
    super(reason);
  }
}

export class AccountService {
  private pending: PendingSignIn | null = null;
  /** Bumped by every sign-in start and every sign-out: a redemption from an older generation never stores its token. */
  private generation = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: AccountDeps) {}

  async startSignIn(): Promise<void> {
    const p = await this.serial(async () => {
      this.generation += 1;
      this.pending = newSignIn(this.deps.now());
      return this.pending;
    });
    const url = new URL('/app/sign-in', this.deps.host());
    url.searchParams.set('challenge', p.challenge);
    url.searchParams.set('state', p.state);
    await this.deps.openExternal(url.toString());
  }

  /** A `howdunnit://` link from the operating system. Never throws and never explains: a bad link is dropped. */
  async acceptLink(link: string): Promise<void> {
    if (this.deps.meetingActive()) return; // the pending sign-in stays; the code can be pasted after the meeting
    const parsed = parseHandBack(link);
    const p = this.livePending();
    if (!parsed || !p || parsed.state !== p.state) return;
    await this.redeem(parsed.code, p).catch(() => undefined);
  }

  async acceptPastedCode(text: string): Promise<AccountResult> {
    if (this.deps.meetingActive()) return { ok: false, reason: 'meeting-running' };
    const p = this.livePending();
    if (!p) return { ok: false, reason: this.pending ? 'expired' : 'no-sign-in' };
    const code = normalisePastedCode(text);
    if (!code) return { ok: false, reason: 'bad-code' };
    try {
      await this.redeem(code, p);
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: e instanceof Discarded ? e.reason : 'server' };
    }
  }

  /**
   * The IPC layer refuses this during a meeting (MEETING_RUNNING). The local session ends first, in one step; the old token is revoked
   * afterwards, outside the lock, so a slow server never holds up or undoes what happens next.
   */
  async signOut(): Promise<void> {
    const old = await this.serial(async () => {
      this.generation += 1;
      this.pending = null;
      const token = this.deps.readToken();
      await this.deps.clearToken();
      this.deps.onChange();
      return token;
    });
    if (old) await this.revoke(old);
  }

  /** Signed out on no token or a 401; any other failure, or a body that is not the server's, throws (the caller shows an error). */
  async status(): Promise<AccountStatus> {
    const token = this.deps.readToken();
    if (!token) return { signedIn: false };
    const res = await this.deps.fetch(new URL('/app/account', this.deps.host()), {
      headers: { 'x-api-key': token },
      redirect: 'error',
    });
    if (res.status === 401) return { signedIn: false };
    if (!res.ok) throw new Error(`account status ${res.status}`);
    const parsed = accountBody.safeParse(await res.json());
    if (!parsed.success) throw new Error('account status reply was not understood');
    return { signedIn: true, ...parsed.data };
  }

  private livePending(): PendingSignIn | null {
    const p = this.pending;
    if (!p || p.used || this.deps.now() - p.startedAt > SIGN_IN_WINDOW_MS) return null;
    return p;
  }

  private async redeem(code: string, p: PendingSignIn): Promise<void> {
    p.used = true; // one use, even when the server refuses
    const generation = this.generation;
    const res = await this.deps.fetch(new URL('/app/token', this.deps.host()), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, verifier: p.verifier }),
      redirect: 'error',
    });
    if (!res.ok) throw new Error(`token ${res.status}`);
    const parsed = tokenBody.safeParse(await res.json());
    if (!parsed.success) throw new Error('token reply was not understood');
    const { token } = parsed.data;
    // Checked inside the lock, after the await: sign-out, a newer sign-in or a meeting may have happened while the server answered.
    const late = await this.serial(async (): Promise<Refused | null> => {
      const why: Refused | null =
        generation !== this.generation || this.pending !== p
          ? 'superseded'
          : this.deps.meetingActive()
            ? 'meeting-running'
            : null;
      if (why) return why;
      await this.deps.writeToken(token);
      this.deps.onChange();
      return null;
    });
    if (late) {
      await this.revoke(token);
      throw new Discarded(late);
    }
  }

  /** Runs account mutations one at a time, in call order; a failure does not block the next. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async revoke(token: string): Promise<void> {
    await this.deps
      .fetch(new URL('/app/sign-out', this.deps.host()), {
        method: 'POST',
        headers: { 'x-api-key': token },
        redirect: 'error',
      })
      .catch(() => undefined);
  }
}
