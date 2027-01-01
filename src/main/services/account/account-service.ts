import { z } from 'zod';
import { newSignIn, type PendingSignIn } from './pkce';
import { noteResetsAt } from './reset-day';
import { notePlanRead } from './plan-gate';
import { accountReasonOfResponse } from '../../../shared/account-reasons';
import type { AccountResult, AccountSignedOut, ServerAccountStatus } from '../../../shared/types';
import { normalisePastedCode, parseHandBack } from './hand-back';
import type { WebPage } from '../../../shared/web-pages';

export const SIGN_IN_WINDOW_MS = 5 * 60_000;
/** How long a revoke waits for the server. It is best effort: the local sign-out never waits for it. */
export const REVOKE_TIMEOUT_MS = 5_000;
/** How long a read of the account state waits for the server. A server that does not answer is "unreadable", which a retry can clear; the token is never cleared by it. */
export const STATUS_TIMEOUT_MS = 8_000;
/**
 * How long redeeming a sign-in code waits for the whole answer. Longer than a read of the state: a code works once, so giving up costs the
 * person the sign-in, where a read is simply asked again.
 */
export const REDEEM_TIMEOUT_MS = 15_000;
/** The longest session token the server takes in `x-api-key` (the server's `session.ts`); a longer one would be refused on every request. */
export const TOKEN_MAX = 256;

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
  /** How long a read of the account state waits; defaults to STATUS_TIMEOUT_MS. */
  statusTimeoutMs?: number;
  /** How long redeeming a sign-in code waits; defaults to REDEEM_TIMEOUT_MS. */
  redeemTimeoutMs?: number;
}

const count = z.number().int().nonnegative();
const billingBody = z.object({
  period: z.enum(['month', 'year']),
  status: z.string().min(1).max(32),
  renewsAt: z.iso.datetime().nullable(),
  endsAt: z.iso.datetime().nullable(),
});
const accountBody = z
  .object({
    email: z.string().min(1).max(320),
    status: z.enum(['pending', 'active', 'stopped']),
    plan: z.object({ id: z.string().min(1).max(64), name: z.string().min(1).max(64) }).nullable(),
    limits: z.object({ meetingMinutes: count, typedQuestions: count, projects: count }).nullable(),
    used: z.object({ meetingMinutes: count, typedQuestions: count, projects: count }),
    projectWorkUsed: z.boolean(),
    answersUsedUp: z.boolean(),
    resetsAt: z.iso.datetime().nullable(),
    billing: billingBody.nullable().optional(),
  })
  .refine((b) => b.status !== 'active' || (b.plan !== null && b.limits !== null));
const tokenBody = z.object({ token: z.string().min(1).max(TOKEN_MAX) });

export type { AccountResult, ServerAccountStatus };

/** A redemption that must not take effect: its token is revoked and nothing is stored. */
class Discarded extends Error {
  constructor(readonly reason: 'code-refused' | 'meeting-running' | 'superseded') {
    super(reason);
  }
}

/** A reply body as JSON; a body that is not JSON throws a constant message, never a piece of the body. */
async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    throw new Error('account reply was not JSON');
  }
}

export class AccountService {
  private pending: PendingSignIn | null = null;
  /** Bumped by every sign-in start and every sign-out: a redemption from an older generation never stores its token. */
  private generation = 0;
  /** Why the last sign-in the browser handed back came to nothing; a new sign-in or a sign-out forgets it. */
  private handBackFailed: AccountSignedOut['signInFailed'];
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: AccountDeps) {}

  /** Whether a session token is stored for this build's server. Says nothing about whether the server still accepts it. */
  hasToken(): boolean {
    return this.deps.readToken() !== null;
  }

  /** Starts a sign-in and says how long main will accept it, so the page can tell the person when it has run out. */
  async startSignIn(intent?: 'sign-up' | 'sign-in'): Promise<{ expiresInMs: number }> {
    const p = await this.serial(async () => {
      this.generation += 1;
      this.handBackFailed = undefined;
      this.pending = newSignIn(this.deps.now());
      return this.pending;
    });
    const url = new URL('/app/sign-in', this.deps.host());
    url.searchParams.set('challenge', p.challenge);
    url.searchParams.set('state', p.state);
    if (intent === 'sign-up') url.searchParams.set('mode', 'sign-up');
    await this.deps.openExternal(url.toString());
    return { expiresInMs: Math.max(0, p.startedAt + SIGN_IN_WINDOW_MS - this.deps.now()) };
  }

  /**
   * A `howdunnit://` link from the operating system. Never throws. A link that does not belong to the sign-in under way is dropped without
   * a word, since any page or program can open one. Once it does belong, a failure ends that sign-in, so the pages are told.
   */
  async acceptLink(link: string): Promise<void> {
    if (this.deps.meetingActive()) return; // the pending sign-in stays; the code can be pasted after the meeting
    const parsed = parseHandBack(link);
    const p = this.livePending();
    if (!parsed || !p || parsed.state !== p.state) return;
    try {
      await this.redeem(parsed.code, p);
    } catch (e) {
      const reason = e instanceof Discarded ? e.reason : 'server';
      // A newer sign-in or a sign-out came first: this one is no longer what the person waits for.
      if (reason === 'superseded' || this.pending !== p) return;
      this.handBackFailed = reason;
      this.deps.onChange();
    }
  }

  async acceptPastedCode(text: string): Promise<AccountResult> {
    if (this.deps.meetingActive()) return { ok: false, reason: 'meeting-running' };
    const p = this.livePending();
    if (!p)
      return {
        ok: false,
        reason: this.pending ? (this.expired(this.pending) ? 'expired' : 'code-refused') : 'no-sign-in',
      };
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
    const held: { token: string | null } = { token: null };
    try {
      await this.serial(async () => {
        this.generation += 1;
        this.pending = null;
        this.handBackFailed = undefined;
        held.token = this.deps.readToken();
        noteResetsAt(null);
        notePlanRead({ signedIn: false });
        try {
          await this.deps.clearToken();
        } finally {
          this.deps.onChange(); // pages learn the state even when the delete failed
        }
      });
    } finally {
      if (held.token) await this.revoke(held.token);
    }
  }

  /**
   * Signed out on no token or a 401. A stored session whose state cannot be read is still a session: the answer says why (`unavailable`),
   * with the server's code when it refused the read (a pause answers 403 hosted_paused) and `unreadable` for anything else, so the
   * caller can keep Sign out in reach. A reply for a token that is no longer the stored one (sign-out or a new sign-in landed meanwhile)
   * is not reported: the current state is asked for once more. Signed out also says why a sign-in the browser handed back failed.
   */
  async status(): Promise<ServerAccountStatus> {
    const s = await this.statusFor(true);
    notePlanRead(s);
    return !s.signedIn && this.handBackFailed ? { signedIn: false, signInFailed: this.handBackFailed } : s;
  }

  private rechecking: Promise<void> | null = null;

  /** Opens one of the website's fixed pages in the browser, on the account server's origin (the server sends a browser on to the website). No request is made and no token is sent. */
  openWeb(page: WebPage): Promise<void> {
    return this.deps.openExternal(new URL(`/${page}`, this.deps.host()).toString());
  }

  /**
   * A request through the account was refused as signed out. The state is read again, once however many refusals arrive together; a
   * session the server no longer knows is cleared there and the pages are told, so every screen shows the signed-out state.
   */
  recheckAfterRefusal(): Promise<void> {
    this.rechecking ??= this.status()
      .then(
        (s) => {
          // A stopped or paused account clears nothing, so nothing has told the pages yet: they read it again.
          if (
            s.signedIn &&
            (s.unavailable === 'account_stopped' ||
              s.unavailable === 'hosted_paused' ||
              (s.unavailable === undefined && s.status === 'stopped'))
          )
            this.deps.onChange();
        },
        () => undefined,
      )
      .finally(() => {
        this.rechecking = null;
      });
    return this.rechecking;
  }

  private async statusFor(mayRetry: boolean): Promise<ServerAccountStatus> {
    const token = this.deps.readToken();
    if (!token) return { signedIn: false };
    let res: Response | null;
    try {
      res = await this.deps.fetch(new URL('/app/account', this.deps.host()), {
        headers: { 'x-api-key': token },
        redirect: 'error',
        signal: AbortSignal.timeout(this.deps.statusTimeoutMs ?? STATUS_TIMEOUT_MS),
      });
    } catch {
      res = null; // no network, no answer in time, or a redirect: nothing of the error is kept
    }
    if (this.deps.readToken() !== token) return mayRetry ? this.statusFor(false) : { signedIn: false };
    if (res?.status === 401) {
      // The server no longer knows this token. It is cleared only if it is still the one that was sent: a newer sign-in keeps its own.
      await this.serial(async () => {
        if (this.deps.readToken() !== token) return;
        try {
          await this.deps.clearToken();
        } finally {
          this.deps.onChange();
        }
      });
      return { signedIn: false };
    }
    if (!res) return { signedIn: true, unavailable: 'unreadable' };
    if (!res.ok) return { signedIn: true, unavailable: (await accountReasonOfResponse(res)) ?? 'unreadable' };
    let json: unknown;
    try {
      json = await readJson(res);
    } catch {
      return { signedIn: true, unavailable: 'unreadable' };
    }
    const parsed = accountBody.safeParse(json);
    if (parsed.success) noteResetsAt(parsed.data.resetsAt);
    return parsed.success ? { signedIn: true, ...parsed.data } : { signedIn: true, unavailable: 'unreadable' };
  }

  private expired(p: PendingSignIn): boolean {
    return this.deps.now() - p.startedAt > SIGN_IN_WINDOW_MS;
  }

  private livePending(): PendingSignIn | null {
    const p = this.pending;
    return !p || p.used || this.expired(p) ? null : p;
  }

  private async redeem(code: string, p: PendingSignIn): Promise<void> {
    p.used = true; // one use, even when the server refuses
    const generation = this.generation;
    const res = await this.deps.fetch(new URL('/app/token', this.deps.host()), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, verifier: p.verifier }),
      redirect: 'error',
      signal: AbortSignal.timeout(this.deps.redeemTimeoutMs ?? REDEEM_TIMEOUT_MS),
    });
    // The server refuses a code it cannot redeem (unknown, used, expired, wrong verifier) with a 400: that is the code's fault, where a
    // network failure or a 5xx is the server's. The sign-in was spent either way.
    if (res.status === 400) throw new Discarded('code-refused');
    if (!res.ok) throw new Error(`token ${res.status}`);
    const parsed = tokenBody.safeParse(await readJson(res));
    if (!parsed.success) throw new Error('token reply was not understood');
    const { token } = parsed.data;
    // Checked inside the lock, after the await: sign-out, a newer sign-in or a meeting may have happened while the server answered.
    const outcome = await this.serial(
      async (): Promise<{ late: Discarded['reason'] | null; replaced: string | null }> => {
        const why: Discarded['reason'] | null =
          generation !== this.generation || this.pending !== p
            ? 'superseded'
            : this.deps.meetingActive()
              ? 'meeting-running'
              : null;
        if (why) return { late: why, replaced: null };
        const replaced = this.deps.readToken();
        await this.deps.writeToken(token);
        this.pending = null; // a finished sign-in leaves nothing to redeem
        this.deps.onChange();
        return { late: null, replaced };
      },
    );
    if (outcome.late) {
      await this.revoke(token);
      throw new Discarded(outcome.late);
    }
    // Signing in while signed in: the old session ends on the server too, after the lock, as sign-out does.
    if (outcome.replaced && outcome.replaced !== token) await this.revoke(outcome.replaced);
  }

  /** Runs account mutations one at a time, in call order; a failure does not block the next. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Asks the server to end the session. Best effort, and bounded: a server that does not answer is given up on after `REVOKE_TIMEOUT_MS`. */
  private async revoke(token: string): Promise<void> {
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const gaveUp = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        stop.abort();
        resolve();
      }, REVOKE_TIMEOUT_MS);
    });
    const asked = (async () => {
      try {
        await this.deps.fetch(new URL('/app/sign-out', this.deps.host()), {
          method: 'POST',
          headers: { 'x-api-key': token },
          redirect: 'error',
          signal: stop.signal,
        });
      } catch {
        // Best effort: the session on this PC is already gone.
      }
    })();
    try {
      await Promise.race([asked, gaveUp]);
    } finally {
      clearTimeout(timer);
    }
  }
}
