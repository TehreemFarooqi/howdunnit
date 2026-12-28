import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applicationsCopy,
  MacUpdates,
  updateBlock,
  type MacUpdatesDeps,
} from '../../../../src/main/services/updates/mac-updates';
import type { UpdateBlock } from '../../../../src/shared/types';

// Electron's updater is handed in by every test; the module's own is never reached.
vi.mock('electron', () => ({ autoUpdater: {} }));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const URL_ = 'https://updates.example.test/releases.json';

class FakeUpdater extends EventEmitter {
  setFeedURL = vi.fn();
  checkForUpdates = vi.fn();
  quitAndInstall = vi.fn();
  download(version: string): void {
    this.emit('update-available');
    this.emit('update-downloaded', {}, '', version, new Date(), URL_);
  }
}

function make(over: Partial<MacUpdatesDeps> = {}) {
  const updater = new FakeUpdater();
  const state = { block: null as UpdateBlock | null, inApplications: true };
  const asked = vi.fn(() => updater);
  const quitForUpdate = vi.fn();
  const changed = vi.fn();
  const updates = new MacUpdates({
    packaged: true,
    paid: true,
    platform: 'darwin',
    url: URL_,
    updater: asked,
    inApplications: () => state.inApplications,
    busy: () => state.block,
    now: () => Date.now(),
    timers: { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as NodeJS.Timeout) },
    quitForUpdate,
    changed,
    log: () => undefined,
    ...over,
  });
  return { updates, updater, state, asked, quitForUpdate, changed };
}
const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-05-05T10:00:00Z'));
});
afterEach(() => vi.useRealTimers());

describe('which builds check for updates', () => {
  it.each([
    ['unpackaged', { packaged: false }],
    ['the free app', { paid: false }],
    ['Windows', { platform: 'win32' }],
    ['Linux', { platform: 'linux' }],
    ['a build with no address', { url: null }],
  ])('%s sets no address and contacts nothing', async (_name, over) => {
    const m = make(over);
    m.updates.start();
    await pass(24 * HOUR);
    expect(m.asked).not.toHaveBeenCalled();
    expect(m.updates.status().state).toBe('unavailable');
    expect(m.updates.restart()).toEqual({ ok: false, reason: 'not-ready' });
  });

  it('a paid app outside the Applications folder checks nothing and says so', async () => {
    const m = make();
    m.state.inApplications = false;
    m.updates.start();
    await pass(24 * HOUR);
    expect(m.asked).not.toHaveBeenCalled();
    expect(m.updates.status().state).toBe('outside-applications');
  });
});

describe('checking', () => {
  it('sets the one address and checks a minute after start, then every six hours', async () => {
    const m = make();
    m.updates.start();
    await pass(MINUTE - 1);
    expect(m.updater.setFeedURL).not.toHaveBeenCalled();
    expect(m.updater.checkForUpdates).not.toHaveBeenCalled();
    await pass(1);
    expect(m.updater.setFeedURL).toHaveBeenCalledExactlyOnceWith({ url: URL_, serverType: 'json' });
    expect(m.updater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(m.updates.status().state).toBe('checking');
    m.updater.emit('update-not-available');
    expect(m.updates.status()).toEqual({ state: 'idle', version: null, lastCheckAt: Date.now() });
    await pass(6 * HOUR - 1);
    expect(m.updater.checkForUpdates).toHaveBeenCalledTimes(1);
    await pass(1);
    expect(m.updater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('starts no check during a meeting, and runs the one that fell due after it', async () => {
    const m = make();
    m.state.block = 'meeting';
    m.updates.start();
    await pass(2 * HOUR);
    expect(m.updater.checkForUpdates).not.toHaveBeenCalled();
    m.state.block = null;
    await pass(MINUTE);
    expect(m.updater.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it('checks while a project is being prepared', async () => {
    const m = make();
    m.state.block = 'preparing';
    m.updates.start();
    await pass(MINUTE);
    expect(m.updater.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it('asks for no second check while one is downloading', async () => {
    const m = make();
    m.updates.start();
    await pass(MINUTE);
    m.updater.emit('update-available');
    expect(m.updates.status().state).toBe('downloading');
    await pass(13 * HOUR);
    expect(m.updater.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it('keeps the ready version and checks no more, since a check would download it again', async () => {
    const m = make();
    m.updates.start();
    await pass(MINUTE);
    m.updater.download('2.3.4');
    expect(m.updates.status()).toEqual({ state: 'ready', version: '2.3.4', lastCheckAt: Date.now() });
    await pass(48 * HOUR);
    expect(m.updater.checkForUpdates).toHaveBeenCalledTimes(1);
    m.updater.emit('error', new Error('late'));
    expect(m.updates.status().state).toBe('ready');
  });

  it('passes on no version that is not a plain version number', async () => {
    const m = make();
    m.updates.start();
    await pass(MINUTE);
    m.updater.download('2.0.0 <script>');
    expect(m.updates.status()).toMatchObject({ state: 'ready', version: null });
  });

  it('listens for errors before anything, and checks again later after one', async () => {
    const m = make();
    m.updater.setFeedURL.mockImplementation(() => expect(m.updater.listenerCount('error')).toBe(1));
    m.updates.start();
    await pass(MINUTE);
    m.updater.emit('error', new Error('no network'));
    expect(m.updates.status()).toEqual({ state: 'failed', version: null, lastCheckAt: null });
    await pass(6 * HOUR);
    expect(m.updates.status().state).toBe('checking');
    expect(m.updater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('an updater that throws while being set up does not end the app, reads as failed, and is set up again', async () => {
    const m = make();
    m.updater.setFeedURL.mockImplementationOnce(() => {
      throw new Error('Could not get code signature');
    });
    m.updates.start();
    await pass(MINUTE);
    expect(m.updates.status().state).toBe('failed');
    expect(m.updater.checkForUpdates).not.toHaveBeenCalled();
    await pass(6 * HOUR);
    expect(m.updater.setFeedURL).toHaveBeenCalledTimes(2);
    expect(m.updater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(m.updates.status().state).toBe('checking');
  });

  it('tells of each change of state', async () => {
    const m = make();
    m.updates.start();
    await pass(MINUTE);
    m.updater.download('2.0.0');
    expect(m.changed).toHaveBeenCalledTimes(3); // checking, downloading, ready
  });
});

describe('restarting into the update', () => {
  const ready = async () => {
    const m = make();
    m.updates.start();
    await pass(MINUTE);
    m.updater.download('2.0.0');
    return m;
  };

  it.each(['meeting', 'preparing'] as const)('is refused during %s, read at the moment of the press', async (block) => {
    const m = await ready();
    m.state.block = block;
    expect(m.updates.restart()).toEqual({ ok: false, reason: block });
    expect(m.updater.quitAndInstall).not.toHaveBeenCalled();
    m.state.block = null;
    expect(m.updates.restart()).toEqual({ ok: true });
    expect(m.updater.quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it('is refused while nothing is ready', async () => {
    const m = make();
    m.updates.start();
    await pass(MINUTE);
    expect(m.updates.restart()).toEqual({ ok: false, reason: 'not-ready' });
    expect(m.updater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('marks the app as quitting when the updater is about to close the windows, however often it says so', async () => {
    const m = await ready();
    m.updater.emit('before-quit-for-update');
    m.updater.emit('before-quit-for-update');
    expect(m.quitForUpdate).toHaveBeenCalledTimes(2);
  });
});

describe('what stops a restart', () => {
  const deps = (over: Partial<Parameters<typeof updateBlock>[0]> = {}) => ({
    meetingActive: () => false,
    projectIds: () => ['a', 'b'],
    indexing: () => false,
    building: () => false,
    ...over,
  });

  it('is a meeting, any project being indexed or prepared, or nothing', () => {
    expect(updateBlock(deps())).toBeNull();
    expect(updateBlock(deps({ meetingActive: () => true, indexing: () => true }))).toBe('meeting');
    expect(updateBlock(deps({ indexing: (id) => id === 'b' }))).toBe('preparing');
    expect(updateBlock(deps({ building: (id) => id === 'b' }))).toBe('preparing');
  });

  it('a project whose state cannot be read stops nothing', () => {
    const building = () => {
      throw new Error('Unknown project.');
    };
    expect(updateBlock(deps({ building }))).toBeNull();
  });
});

describe('a first start outside the Applications folder', () => {
  type Conflict = 'exists' | 'existsAndRunning';
  function dialogs(response: number, over: { conflict?: Conflict; there?: boolean[] } = {}) {
    const shown: { message: string; detail: string; buttons: string[] }[] = [];
    const moved: boolean[] = [];
    // What each look into the Applications folder finds, in order; the last one holds from then on.
    const there = [...(over.there ?? [false])];
    return {
      shown,
      moved,
      io: {
        show: vi.fn(async (o: { message: string; detail: string; buttons: string[] }) => {
          shown.push(o);
          return { response: o.buttons.length > 1 ? response : 0 };
        }),
        copyThere: vi.fn(() => (there.length > 1 ? there.shift()! : there[0]!)),
        move: vi.fn((handler: (c: Conflict) => boolean) => {
          const go = over.conflict ? handler(over.conflict) : true;
          moved.push(go);
          return go;
        }),
      },
    };
  }
  const outside = (over: Partial<MacUpdatesDeps> = {}) => {
    const m = make(over);
    m.state.inApplications = false;
    return m;
  };
  const expectAnotherCopy = (d: ReturnType<typeof dialogs>): void => {
    const last = d.shown.at(-1)!;
    expect(last.buttons).toEqual(['OK']);
    expect(last.message).toContain('Another copy');
    expect(last.detail).toContain('does not update itself');
    expect(last.detail).toContain('Finder');
  };

  it('offers to move the app, and moves it on a yes', async () => {
    const d = dialogs(0);
    await outside().updates.offerMove(d.io);
    expect(d.shown[0]!.buttons).toEqual(['Move to Applications', 'Not now']);
    expect(d.moved).toEqual([true]);
    expect(d.shown).toHaveLength(1);
  });

  it('does nothing on Not now', async () => {
    const d = dialogs(1);
    await outside().updates.offerMove(d.io);
    expect(d.io.move).not.toHaveBeenCalled();
  });

  it('with a copy already there, offers no move, says so, and asks Electron for nothing', async () => {
    const d = dialogs(0, { there: [true] });
    await outside().updates.offerMove(d.io);
    expect(d.io.move).not.toHaveBeenCalled();
    expect(d.shown).toHaveLength(1);
    expectAnotherCopy(d);
  });

  it('looks again after the yes: a copy put there while the dialog was open is not moved over', async () => {
    const d = dialogs(0, { there: [false, true] });
    await outside().updates.offerMove(d.io);
    expect(d.io.move).not.toHaveBeenCalled();
    expectAnotherCopy(d);
  });

  it.each(['exists', 'existsAndRunning'] as const)('never lets Electron go on over a copy (%s)', async (conflict) => {
    const d = dialogs(0, { conflict });
    await outside().updates.offerMove(d.io);
    expect(d.moved).toEqual([false]);
    expect(d.shown).toHaveLength(2);
    expectAnotherCopy(d);
  });

  it('says so when the move throws', async () => {
    const d = dialogs(0);
    d.io.move.mockImplementation(() => {
      throw new Error('Failed to copy current bundle to the applications folder');
    });
    await outside().updates.offerMove(d.io);
    expect(d.shown).toHaveLength(2);
    expect(d.shown[1]!.message).toContain('could not be moved');
  });

  it('says nothing when the person cancelled the password question', async () => {
    const d = dialogs(0);
    d.io.move.mockImplementation(() => {
      throw new Error('User rejected the authorization request');
    });
    await outside().updates.offerMove(d.io);
    expect(d.shown).toHaveLength(1);
  });

  it('asks nothing inside Applications, or in a build that does not update itself', async () => {
    for (const m of [make(), outside({ paid: false }), outside({ packaged: false }), outside({ platform: 'win32' })]) {
      const d = dialogs(0);
      await m.updates.offerMove(d.io);
      expect(d.io.show).not.toHaveBeenCalled();
      expect(d.io.copyThere).not.toHaveBeenCalled();
    }
  });

  it("looks for the running bundle's own name in the Applications folder", () => {
    expect(applicationsCopy('/Users/a/Downloads/Howdunnit 2.app/Contents/MacOS/Howdunnit')).toBe(
      '/Applications/Howdunnit 2.app',
    );
  });
});
