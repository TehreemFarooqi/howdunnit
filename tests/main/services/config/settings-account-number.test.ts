import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tempDir } from '../../../helpers/temp';

const h = vi.hoisted(() => ({ dir: '' }));
vi.mock('electron', () => ({ app: { getPath: () => h.dir } }));

// A project's number with the account is the one thing of an entry that can be lost without losing the project.

const here = process.platform === 'win32' ? 'C:\\work\\here' : '/work/here';
const elsewhere = process.platform === 'win32' ? '/work/there' : 'C:\\work\\there';
const NUMBER = 'a'.repeat(32);

beforeEach(() => {
  h.dir = tempDir('howdunnit-settings-');
  vi.resetModules();
});

const load = async (projects: unknown[]) => {
  writeFileSync(join(h.dir, 'settings.json'), JSON.stringify({ projects }));
  return (await import('../../../../src/main/services/config/settings')).settings();
};

describe('the account number of a stored project', () => {
  it.each([['not hex'], [12], [null], ['ab'], [{}]])('damaged (%j) is dropped and the project stays', async (bad) => {
    const store = await load([{ id: 'p1', name: 'A', path: here, accountProject: bad }]);
    expect(store.get().projects).toEqual([{ id: 'p1', name: 'A', path: here }]);
  });

  it('stays in the file for a project of another system', async () => {
    const store = await load([{ id: 'p2', name: 'B', path: elsewhere, accountProject: NUMBER }]);
    store.set({ projects: [{ id: 'p1', name: 'A', path: here }] });
    const saved = JSON.parse(readFileSync(join(h.dir, 'settings.json'), 'utf8')) as { projects: unknown[] };
    expect(saved.projects).toContainEqual({ id: 'p2', name: 'B', path: elsewhere, accountProject: NUMBER });
  });
});
