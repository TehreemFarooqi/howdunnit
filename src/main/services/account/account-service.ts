import { z } from 'zod';
import { newSignIn, type PendingSignIn } from './pkce';
import { accountReasonOfResponse } from '../../../shared/account-reasons';
import type { AccountResult, ServerAccountStatus } from '../../../shared/types';
import { normalisePastedCode, parseHandBack } from './hand-back';
import { fetchPlans, openBilling, PaymentError, startCheckout, type PaymentsDeps } from './payments';
import type { CheckoutRequest, PlanList } from '../../../shared/payments';

export const SIGN_IN_WINDOW_MS = 5 * 60_000;
/** How long a revoke waits for the server. It is best effort: the local sign-out never waits for it. */
export const REVOKE_TIMEOUT_MS = 5_000;
/** How long a read of the account state waits for the server. A server that does not answer is "unreadable", which a retry can clear; the token is never cleared by it. */
export const STATUS_TIMEOUT_MS = 8_000;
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
    limits: z
      .object({ meetingMinutes: count, typedQuestions: count, newPages: count, pageUpdates: count, projects: count })
      .nullable(),
    used: z.object({ meetingMinutes: count, typedQuestions: count, newPages: count, pageUpdates: count }),
    resetsAt: z.iso.datetime(),
    billing: billingBody.nullable().optional(),
  })
  .refine((b) => b.status !== 'active' || (b.plan !== null && b.limits !== null));
const tokenBody = z.object({ token: z.string().min(1).max(TOKEN_MAX) });

export type { AccountResult, ServerAccountStatus };

type Refused = Extract<AccountResult, { ok: false }>['reason'];

/** A redemption that must not take effect: its token is revoked and nothing is stored. */
class Discarded extends Error {
  constructor(readonly reason: Refused) {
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
        held.token = this.deps.readToken();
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
   * is not reported: the current state is asked for once more.
   */
  async status(): Promise<ServerAccountStatus> {
    return this.statusFor(true);
  }

  private rechecking: Promise<void> | null = null;

  private get payments(): PaymentsDeps {
    return {
      host: this.deps.host,
      readToken: this.deps.readToken,
      fetch: this.deps.fetch,
      openExternal: this.deps.openExternal,
    };
  }

  /** A payment call that the server refused as signed out has the account state read again, as every other refused call does. */
  private async paymentCall<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (e) {
      if (e instanceof PaymentError && e.reason === 'not_signed_in') void this.recheckAfterRefusal();
      throw e;
    }
  }

  /** The plans the server offers, with their prices. Rejects with a PaymentError. */
  plans(): Promise<PlanList> {
    return this.paymentCall(() => fetchPlans(this.payments));
  }

  /** Starts a checkout for a plan from the list and opens Creem's page for it in the browser. Rejects with a PaymentError. */
  checkout(req: CheckoutRequest): Promise<void> {
    return this.paymentCall(() => startCheckout(this.payments, req));
  }

  /** Opens Creem's billing page for the account's plan in the browser. Rejects with a PaymentError. */
  openBilling(): Promise<void> {
    return this.paymentCall(() => openBilling(this.payments));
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
    });
    // The server refuses a code it cannot redeem (unknown, used, expired, wrong verifier) with a 400: that is the code's fault, where a
    // network failure or a 5xx is the server's. The sign-in was spent either way.
    if (res.status === 400) throw new Discarded('code-refused');
    if (!res.ok) throw new Error(`token ${res.status}`);
    const parsed = tokenBody.safeParse(await readJson(res));
    if (!parsed.success) throw new Error('token reply was not understood');
    const { token } = parsed.data;
    // Checked inside the lock, after the await: sign-out, a newer sign-in or a meeting may have happened while the server answered.
    const outcome = await this.serial(async (): Promise<{ late: Refused | null; replaced: string | null }> => {
      const why: Refused | null =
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
    });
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
