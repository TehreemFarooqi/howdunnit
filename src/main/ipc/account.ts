import { BrowserWindow } from 'electron';
import { INVOKE_ARGS, IPC } from '../../shared/ipc-contract';
import { howdunnitSpec } from '../../shared/provider-specs/howdunnit';
import { applySettingsPatch } from '../services/config/settings-patch';
import { settings } from '../services/config/settings';
import { getNotes } from '../services/registry';
import type { AccountSignInStarted, AccountStatus, AccountUseResult } from '../../shared/types';
import type { AccountService, ServerAccountStatus } from '../services/account/account-service';
import { PaymentError } from '../services/account/payments';
import { PAYMENT_SENTENCES, type PlanList } from '../../shared/payments';
import { MEETING_RUNNING } from '../services/project/consent-text';
import { mainWindowId } from '../windows/main-window';
import { handle } from './handle';
import { UserFacingError } from './user-facing-error';

export interface AccountIpcDeps {
  service: Pick<
    AccountService,
    'status' | 'startSignIn' | 'acceptPastedCode' | 'signOut' | 'hasToken' | 'plans' | 'checkout' | 'openBilling'
  >;
  /** A meeting is starting or listening, or a bar exists (T26). */
  meetingActive(): boolean;
  /** The projects whose agreement to send them to the AI provider is on record, by id and name, as they are now. */
  preparedProjects(): { id: string; name: string }[];
  /** Main's own write of the answers provider; the renderer's settings schema refuses the account provider. */
  useAccountProvider(): Promise<unknown>;
}

/** A readable status also says how many projects are connected; every other result is passed on as it is. */
export function withProjects(s: ServerAccountStatus, connected: number): AccountStatus {
  return 'status' in s ? { ...s, projectsConnected: connected } : s;
}

/** Exactly the same ids, once each: a repeated id never stands in for a missing one. */
function sameProjects(confirmed: readonly string[], current: readonly string[]): boolean {
  const have = new Set(confirmed);
  return confirmed.length === current.length && have.size === confirmed.length && current.every((id) => have.has(id));
}

/**
 * The Howdunnit account channels, registered only in the Store build. Main window only. Everything that changes state is refused while
 * a meeting runs, before the service is touched (T26); `account:use` is the only way the answers provider becomes the account (T33).
 */
export function registerAccountIpc(d: AccountIpcDeps): void {
  const notDuringMeeting = (): void => {
    if (d.meetingActive()) throw new UserFacingError(MEETING_RUNNING);
  };
  handle(IPC.accountStatus, INVOKE_ARGS[IPC.accountStatus], async () =>
    withProjects(await d.service.status(), d.preparedProjects().length),
  );
  handle(IPC.accountSignIn, INVOKE_ARGS[IPC.accountSignIn], async (_e, ...args): Promise<AccountSignInStarted> => {
    notDuringMeeting();
    return d.service.startSignIn(args[0]?.intent);
  });
  handle(IPC.accountPasteCode, INVOKE_ARGS[IPC.accountPasteCode], (_e, text) => {
    notDuringMeeting();
    return d.service.acceptPastedCode(text);
  });
  handle(IPC.accountSignOut, INVOKE_ARGS[IPC.accountSignOut], async () => {
    notDuringMeeting();
    await d.service.signOut();
  });
  handle(IPC.accountHostedProjects, INVOKE_ARGS[IPC.accountHostedProjects], () => d.preparedProjects());
  // A payment call that fails reaches the window as the sentence for the server's code, and as nothing else of the failure.
  const sentence = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (err) {
      if (err instanceof PaymentError) throw new UserFacingError(PAYMENT_SENTENCES[err.reason]);
      throw err;
    }
  };
  handle(IPC.accountPlans, INVOKE_ARGS[IPC.accountPlans], (): Promise<PlanList> => sentence(() => d.service.plans()));
  handle(IPC.accountCheckout, INVOKE_ARGS[IPC.accountCheckout], (_e, req) => {
    notDuringMeeting();
    return sentence(() => d.service.checkout(req));
  });
  handle(IPC.accountBilling, INVOKE_ARGS[IPC.accountBilling], () => sentence(() => d.service.openBilling()));
  handle(
    IPC.accountUse,
    INVOKE_ARGS[IPC.accountUse],
    async (_e, { confirmedProjectIds }): Promise<AccountUseResult> => {
      notDuringMeeting();
      if (!d.service.hasToken()) return { ok: false, reason: 'not-signed-in' };
      // What the person confirmed must be the list as it is now: a project prepared since the confirmation was shown is not covered by it.
      if (
        !sameProjects(
          confirmedProjectIds,
          d.preparedProjects().map((p) => p.id),
        )
      ) {
        return { ok: false, reason: 'projects-changed' };
      }
      await d.useAccountProvider();
      return { ok: true };
    },
  );
}

/** The real dependencies: the notes service says which projects are prepared, and the provider is written through main's own settings path. */
export function realAccountDeps(service: AccountIpcDeps['service'], meetingActive: () => boolean): AccountIpcDeps {
  return {
    service,
    meetingActive,
    preparedProjects: () =>
      settings()
        .get()
        .projects.filter((p) => getNotes().agreed(p.id))
        .map((p) => ({ id: p.id, name: p.name })),
    useAccountProvider: () =>
      applySettingsPatch({
        llm: { provider: howdunnitSpec.id, model: howdunnitSpec.models.answer },
      }),
  };
}

/** Tells the main window the account state changed, so it asks for it again. Carries no payload; nothing else is told. */
export function notifyAccountChanged(): void {
  const main = mainWindowId();
  if (main === null) return;
  for (const win of BrowserWindow.getAllWindows()) {
    try {
      if (!win.isDestroyed() && win.webContents.id === main) win.webContents.send(IPC.evAccountChanged);
    } catch {
      // A window being torn down is not told.
    }
  }
}
