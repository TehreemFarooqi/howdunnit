import { BrowserWindow } from 'electron';
import { INVOKE_ARGS, IPC } from '../../shared/ipc-contract';
import { settings } from '../services/config/settings';
import { getNotes } from '../services/registry';
import type { AccountSignInStarted, AccountStatus } from '../../shared/types';
import type { AccountService, ServerAccountStatus } from '../services/account/account-service';
import { MEETING_RUNNING } from '../services/project/consent-text';
import { mainWindowId } from '../windows/main-window';
import { handle } from './handle';
import { UserFacingError } from './user-facing-error';

export interface AccountIpcDeps {
  service: Pick<AccountService, 'status' | 'startSignIn' | 'acceptPastedCode' | 'signOut' | 'openWeb'>;
  /** A meeting is starting or listening, or a bar exists (T26). */
  meetingActive(): boolean;
  /** The projects whose agreement to send them to the AI provider is on record, by id and name, as they are now. */
  preparedProjects(): { id: string; name: string }[];
}

/** A readable status also says how many projects are connected; every other result is passed on as it is. */
export function withProjects(s: ServerAccountStatus, connected: number): AccountStatus {
  return 'status' in s ? { ...s, projectsConnected: connected } : s;
}

/**
 * The Howdunnit account channels, registered only in the Store build. Main window only. Everything that changes state is refused while
 * a meeting runs, before the service is touched (T26). The answers provider is the account because the build says so (T33), not because a channel sets it.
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
  // The pricing page is where a plan is bought, so it is refused while a meeting runs as a checkout was; the account page is not.
  handle(IPC.accountOpenWeb, INVOKE_ARGS[IPC.accountOpenWeb], (_e, page) => {
    if (page === 'pricing') notDuringMeeting();
    return d.service.openWeb(page);
  });
}

/** The real dependencies: the notes service says which projects are prepared. */
export function realAccountDeps(service: AccountIpcDeps['service'], meetingActive: () => boolean): AccountIpcDeps {
  return {
    service,
    meetingActive,
    preparedProjects: () =>
      settings()
        .get()
        .projects.filter((p) => getNotes().agreed(p.id))
        .map((p) => ({ id: p.id, name: p.name })),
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
