import type * as ChildProcess from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The main process's entry point is run with its windows and services stood in for, to see what it joins to what.

const h = vi.hoisted(() => ({
  /** What the variable held when the first import behind the entry point's first one was loaded. */
  seen: [] as (string | undefined)[],
  asked: undefined as undefined | (() => void),
  stays: undefined as undefined | (() => void),
  notes: { sessionEndAsked: vi.fn(), sessionStays: vi.fn(), quitting: vi.fn() },
}));

vi.mock('node:child_process', async (importOriginal) => {
  h.seen.push(process.env.NoDefaultCurrentDirectoryInExePath);
  return importOriginal<typeof ChildProcess>();
});
vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    commandLine: { hasSwitch: () => false, appendSwitch: () => {} },
    whenReady: () => new Promise(() => {}),
    on: () => {},
    getPath: () => '',
    getAppPath: () => '',
  },
  dialog: {},
  nativeTheme: {},
  session: {},
  shell: {},
}));
vi.mock('../../src/main/ipc', () => ({ registerIpc: () => {}, meetingActive: () => false }));
vi.mock('../../src/main/services/registry', () => ({ getNotes: () => h.notes }));
vi.mock('../../src/main/windows/single-instance', () => ({ claimSingleInstance: () => false }));
vi.mock('../../src/main/windows/main-window', () => ({
  isQuitting: () => false,
  onQuitting: () => {},
  onSessionEndAsked: (asked: () => void, stays: () => void) => Object.assign(h, { asked, stays }),
}));

describe('the main process’s entry point', () => {
  afterEach(() => {
    delete process.env.NoDefaultCurrentDirectoryInExePath;
  });

  it('turns the current folder off before it loads anything else, and tells the notes what Windows asks', async () => {
    delete process.env.NoDefaultCurrentDirectoryInExePath;
    await import('../../src/main/index');
    expect(h.seen[0]).toBe('1');
    h.asked!();
    expect(h.notes.sessionEndAsked).toHaveBeenCalledOnce();
    expect(h.notes.sessionStays).not.toHaveBeenCalled();
    h.stays!();
    expect(h.notes.sessionStays).toHaveBeenCalledOnce();
  });
});
