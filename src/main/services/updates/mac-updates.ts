import { autoUpdater } from 'electron';
import { posix } from 'node:path';
import type { UpdateBlock, UpdateRestartResult, UpdateState, UpdateStatus } from '../../../shared/types';
import { errorTag } from '../../brain/model/errors';

// The paid Mac app's updates (T40), with Electron's own updater: it asks one address, downloads a newer version and installs it when the
// app quits or the user presses Restart. This is the one file that names Electron's `autoUpdater` (an ESLint rule).

/** The first check after a start, the time between checks, and how soon a check that fell due during a meeting is looked at again. */
const FIRST_CHECK_MS = 60_000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const AFTER_MEETING_MS = 60_000;

const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;

/** The message of the error Electron's mover throws when the person closes the password question: its only sign of it. */
const PASSWORD_CANCELLED = 'User rejected the authorization request';

/** What this module uses of Electron's updater. */
export interface Updater {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  setFeedURL(options: { url: string; serverType: 'json' }): void;
  checkForUpdates(): void;
  quitAndInstall(): void;
}

export interface MacUpdatesDeps {
  packaged: boolean;
  /** The paid build. */
  paid: boolean;
  platform: string;
  /** The address the build holds, or null. */
  url: string | null;
  /** Electron's updater unless a test passes its own. Asked for only in a build that updates itself. */
  updater?: () => Updater;
  inApplications(): boolean;
  /** What stands in the way of a restart now. A check waits only for a meeting. */
  busy(): UpdateBlock | null;
  now(): number;
  timers: { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void };
  /** The updater is about to close the windows: what `before-quit` does, since that comes only afterwards. May be called twice. */
  quitForUpdate(): void;
  /** The status changed. */
  changed(): void;
  log(line: string): void;
}

/** Where the move would put the bundle that holds `exe` (`<name>.app/Contents/MacOS/<name>`): the same name, in Applications. */
export function applicationsCopy(exe: string): string {
  return posix.join('/Applications', posix.basename(posix.join(exe, '../../..')));
}

/** The move a first start outside Applications offers: the dialog, and Electron's `app.moveToApplicationsFolder`. */
export interface MoveDialogs {
  show(options: {
    type: 'question' | 'warning';
    message: string;
    detail: string;
    buttons: string[];
    defaultId: number;
    cancelId: number;
  }): Promise<{ response: number }>;
  /** Whether something with this bundle's name is in the Applications folder (`applicationsCopy`). */
  copyThere(): boolean;
  move(conflictHandler: (conflict: 'exists' | 'existsAndRunning') => boolean): boolean;
}

/** What stops a restart now: a meeting, or a project that is being indexed or prepared. */
export function updateBlock(d: {
  meetingActive(): boolean;
  projectIds(): string[];
  indexing(id: string): boolean;
  building(id: string): boolean;
}): UpdateBlock | null {
  if (d.meetingActive()) return 'meeting';
  const preparing = d.projectIds().some((id) => {
    if (d.indexing(id)) return true;
    try {
      return d.building(id);
    } catch {
      return false; // a project that cannot be read is not being prepared
    }
  });
  return preparing ? 'preparing' : null;
}

export class MacUpdates {
  private state: UpdateState;
  private version: string | null = null;
  private lastCheckAt: number | null = null;
  private updater: Updater | null = null;
  private timer: unknown = null;

  constructor(private readonly deps: MacUpdatesDeps) {
    this.state = this.updatesItself() ? 'idle' : 'unavailable';
  }

  /** A packaged paid app on a Mac, with an address. Any other build contacts nothing. */
  private updatesItself(): boolean {
    const { packaged, paid, platform, url } = this.deps;
    return packaged && paid && platform === 'darwin' && url !== null;
  }

  /** Once, when the app is ready. From outside the Applications folder an update cannot be installed, so nothing is asked. */
  start(): void {
    if (!this.updatesItself() || this.updater !== null) return;
    if (!this.deps.inApplications()) {
      this.state = 'outside-applications';
      return;
    }
    try {
      const updater = this.deps.updater ? this.deps.updater() : (autoUpdater as unknown as Updater);
      this.updater = updater;
      // First: an `error` event with no listener ends the app.
      updater.on('error', (err) => this.failed(err));
      updater.on('update-available', () => this.set('downloading'));
      updater.on('update-not-available', () => {
        this.lastCheckAt = this.deps.now();
        this.deps.log('[updates] no newer version');
        this.set('idle');
      });
      updater.on('update-downloaded', (_event, _notes, name) => this.downloaded(name));
      updater.on('before-quit-for-update', () => this.deps.quitForUpdate());
    } catch (err) {
      this.failed(err);
      return;
    }
    this.schedule(FIRST_CHECK_MS);
  }

  status(): UpdateStatus {
    return { state: this.state, version: this.version, lastCheckAt: this.lastCheckAt };
  }

  /** Restart into the downloaded version. What stands in the way is read now, not when the button was drawn. */
  restart(): UpdateRestartResult {
    if (this.state !== 'ready' || this.updater === null) return { ok: false, reason: 'not-ready' };
    const block = this.deps.busy();
    if (block !== null) return { ok: false, reason: block };
    this.updater.quitAndInstall();
    return { ok: true };
  }

  /**
   * A first start outside Applications offers to move the app there; it is asked at each such start. Never over a copy
   * that is there: Electron's mover (shell/browser/ui/cocoa/electron_bundle_mover.mm) reports one without its version,
   * looks for a running one by the letter case of its path, and where it needs an administrator's password it deletes
   * the old one without asking the conflict handler. So the move is offered only when nothing of this name is there.
   */
  async offerMove(dialogs: MoveDialogs): Promise<void> {
    if (!this.updatesItself() || this.deps.inApplications()) return;
    if (dialogs.copyThere()) return this.tellOfCopy(dialogs);
    const { response } = await dialogs.show({
      type: 'question',
      message: 'Move Howdunnit to the Applications folder?',
      detail: 'Howdunnit updates itself only from the Applications folder.',
      buttons: ['Move to Applications', 'Not now'],
      defaultId: 0,
      cancelId: 1,
    });
    if (response !== 0) return;
    // Looked at again: the question may have stood open while a copy was put there.
    if (dialogs.copyThere()) return this.tellOfCopy(dialogs);
    let conflict = false;
    try {
      // A copy that appears in between is left as it is, running or not.
      dialogs.move(() => {
        conflict = true;
        return false;
      });
    } catch (err) {
      if (err instanceof Error && err.message === PASSWORD_CANCELLED) return;
      this.deps.log(`[updates] the move did not work: ${errorTag(err)}`);
      await this.tell(dialogs, 'Howdunnit could not be moved.', 'Drag it into the Applications folder in Finder.');
      return;
    }
    if (conflict) await this.tellOfCopy(dialogs);
  }

  private tellOfCopy(dialogs: MoveDialogs): Promise<void> {
    return this.tell(
      dialogs,
      'Another copy of Howdunnit is in the Applications folder.',
      'This copy does not update itself. You can replace the copy there in Finder.',
    );
  }

  private async tell(dialogs: MoveDialogs, message: string, detail: string): Promise<void> {
    await dialogs.show({ type: 'warning', message, detail, buttons: ['OK'], defaultId: 0, cancelId: 0 });
  }

  private downloaded(name: unknown): void {
    // A version that is downloaded is not checked for again: the updater would download it a second time.
    if (this.timer !== null) this.deps.timers.clear(this.timer);
    this.timer = null;
    this.version = typeof name === 'string' && VERSION.test(name) ? name : null;
    this.lastCheckAt = this.deps.now();
    this.deps.log('[updates] an update is ready');
    this.set('ready');
  }

  private failed(err: unknown): void {
    this.deps.log(`[updates] a check did not work: ${errorTag(err)}`);
    if (this.state !== 'ready') this.set('failed');
  }

  private set(state: UpdateState): void {
    if (this.state === state) return;
    this.state = state;
    this.deps.changed();
  }

  private schedule(ms: number): void {
    this.timer = this.deps.timers.set(() => this.due(), ms);
  }

  private due(): void {
    if (this.deps.busy() === 'meeting') {
      this.schedule(AFTER_MEETING_MS);
      return;
    }
    this.schedule(CHECK_EVERY_MS);
    // A check or a download that is still under way is not started again.
    if (this.state === 'checking' || this.state === 'downloading') return;
    this.set('checking');
    try {
      // The address is set at each check, so a set-up that did not work is tried again.
      this.updater!.setFeedURL({ url: this.deps.url!, serverType: 'json' });
      this.updater!.checkForUpdates();
    } catch (err) {
      this.failed(err);
    }
  }
}
