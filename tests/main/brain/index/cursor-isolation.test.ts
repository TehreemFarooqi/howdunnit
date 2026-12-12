import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CursorSource } from '../../../../src/main/brain/index/sources/cursor';

const realCursorUser = join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'Cursor', 'User');

describe('Cursor history stays off the real user folder during tests', () => {
  it('points the default Cursor folder at an empty folder under vitest', () => {
    const src = new CursorSource();
    expect(src.userDir).toBe(process.env.HOWDUNNIT_CURSOR_DIR);
    expect(src.userDir.startsWith(tmpdir())).toBe(true);
    expect(src.userDir).not.toBe(realCursorUser);
    expect(existsSync(join(src.userDir, 'globalStorage', 'state.vscdb'))).toBe(false);
  });

  it('ignores HOWDUNNIT_E2E_CURSOR_DIR, which only the unpackaged test build reads', () => {
    const previous = process.env.HOWDUNNIT_E2E_CURSOR_DIR;
    process.env.HOWDUNNIT_E2E_CURSOR_DIR = join(tmpdir(), 'not-a-cursor-home');
    try {
      const src = new CursorSource();
      expect(src.userDir).not.toContain('not-a-cursor-home');
      expect(src.userDir).toBe(process.env.HOWDUNNIT_CURSOR_DIR);
    } finally {
      if (previous === undefined) delete process.env.HOWDUNNIT_E2E_CURSOR_DIR;
      else process.env.HOWDUNNIT_E2E_CURSOR_DIR = previous;
    }
  });

  it('ignores HOWDUNNIT_CURSOR_DIR when Vitest is not running', () => {
    const previousVitest = process.env.VITEST;
    const previousCursor = process.env.HOWDUNNIT_CURSOR_DIR;
    delete process.env.VITEST;
    process.env.HOWDUNNIT_CURSOR_DIR = join(tmpdir(), 'cursor-gate-probe');
    try {
      const src = new CursorSource();
      expect(src.userDir).not.toContain('cursor-gate-probe');
      expect(src.userDir.replace(/\\/g, '/')).toMatch(/Cursor\/User$/);
    } finally {
      if (previousVitest === undefined) delete process.env.VITEST;
      else process.env.VITEST = previousVitest;
      if (previousCursor === undefined) delete process.env.HOWDUNNIT_CURSOR_DIR;
      else process.env.HOWDUNNIT_CURSOR_DIR = previousCursor;
    }
  });

  it('does not open a database when a sync is given no sources and no Cursor folder', async () => {
    const src = new CursorSource();
    await expect(src.readProblem()).resolves.toBeUndefined();
    expect(src.userDir).not.toBe(realCursorUser);
  });
});
