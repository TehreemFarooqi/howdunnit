import { tempDir } from '../../../helpers/temp';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { MAX_REFERENCE_PATH_CHARS } from '../../../../src/shared/constants';
import { resolveInsideProject, revealReference } from '../../../../src/main/services/ask/reference';

const NOT_IN_PROJECT =
  'That file is not in the project folder. It may have moved, been deleted, or be outside the project.';

vi.mock('electron', () => ({
  app: { getPath: () => '', isPackaged: false },
  shell: { showItemInFolder: vi.fn() },
  clipboard: { writeText: vi.fn() },
  dialog: {},
}));

const BS = String.fromCharCode(92);
const NUL = String.fromCharCode(0);
const COLON = String.fromCharCode(58);
const win = (...parts: string[]): string => parts.join(BS);

const base = tempDir('ref-');
afterAll(() => rmSync(base, { recursive: true, force: true }));
const root = join(base, 'proj');
const sibling = join(base, 'proj-evil'); // shares the prefix of the root's name
const outside = join(base, 'outside');
for (const d of [join(root, 'src'), join(root, 'sp ace'), sibling, outside]) mkdirSync(d, { recursive: true });
writeFileSync(join(root, 'src', 'queue.ts'), 'x');
writeFileSync(join(root, 'sp ace', 'café.ts'), 'x');
writeFileSync(join(sibling, 'x.txt'), 'x');
writeFileSync(join(outside, 'secret.txt'), 'x');

function link(target: string, path: string, type: 'junction' | 'file' | 'dir'): boolean {
  try {
    symlinkSync(target, path, type);
    return true;
  } catch {
    return false;
  }
}
const junctionToOutside = link(outside, join(root, 'out-link'), 'junction');
const junctionToSibling = link(sibling, join(root, 'sib-link'), 'junction');
const dirLinkToOutside = link(outside, join(root, 'out-dirlink'), 'dir');
const fileLink = link(join(outside, 'secret.txt'), join(root, 'secret-link.txt'), 'file');

describe('resolveInsideProject', () => {
  it('returns the real path of a file inside the root, with either slash and non-ASCII names', async () => {
    expect(await resolveInsideProject(root, 'src/queue.ts')).toMatch(/queue\.ts$/);
    expect(await resolveInsideProject(root, win('src', 'queue.ts'))).toMatch(/queue\.ts$/);
    expect(await resolveInsideProject(root, 'sp ace/café.ts')).toMatch(/café\.ts$/);
    expect(await resolveInsideProject(root, './src/../src/queue.ts')).toMatch(/queue\.ts$/);
  });

  it('refuses ".." in every spelling', async () => {
    const rels = [
      '../outside/secret.txt',
      win('..', 'outside', 'secret.txt'),
      'src/../../outside/secret.txt',
      '../proj-evil/x.txt',
      '%2e%2e/outside/secret.txt',
      '..%2foutside%2fsecret.txt',
      '....//outside/secret.txt',
    ];
    for (const rel of rels) expect(await resolveInsideProject(root, rel), rel).toBeNull();
  });

  it('refuses absolute paths, other drives, UNC paths and drive-relative paths', async () => {
    const rels = [
      join(outside, 'secret.txt'),
      '/outside/secret.txt',
      win('', 'outside', 'secret.txt'),
      `Z${COLON}${BS}secret.txt`,
      `C${COLON}${BS}Windows${BS}win.ini`,
      `C${COLON}win.ini`,
      win('', '', 'server', 'share', 'x.txt'),
      '//server/share/x.txt',
      win('', '', '?', `C${COLON}`, 'Windows', 'win.ini'),
    ];
    for (const rel of rels) expect(await resolveInsideProject(root, rel), rel).toBeNull();
  });

  it('refuses stream names, NUL bytes, empty and over-long input', async () => {
    const rels = [
      `src/queue.ts${COLON}evil`,
      `src/queue.ts${COLON}${COLON}$DATA`,
      `src/queue.ts${NUL}.txt`,
      '',
      'a/'.repeat(600),
      'a'.repeat(MAX_REFERENCE_PATH_CHARS + 1),
    ];
    for (const rel of rels) expect(await resolveInsideProject(root, rel), JSON.stringify(rel.slice(0, 20))).toBeNull();
  });

  it('refuses a missing file and a folder', async () => {
    expect(await resolveInsideProject(root, 'src/missing.ts')).toBeNull();
    expect(await resolveInsideProject(root, 'src')).toBeNull();
    expect(await resolveInsideProject(root, '.')).toBeNull();
  });

  it('refuses to follow a junction out of the root, and one into a sibling that shares the root name prefix', async (ctx) => {
    if (process.env.CI) expect(junctionToOutside && junctionToSibling, 'junctions must be creatable on CI').toBe(true);
    if (!junctionToOutside || !junctionToSibling) return ctx.skip('this OS refused to create a junction');
    expect(await resolveInsideProject(root, 'out-link/secret.txt')).toBeNull();
    expect(await resolveInsideProject(root, 'sib-link/x.txt')).toBeNull();
  });

  it('refuses to follow a directory symlink out of the root', async (ctx) => {
    if (!dirLinkToOutside) return ctx.skip('creating directory symlinks needs a privilege here');
    expect(await resolveInsideProject(root, 'out-dirlink/secret.txt')).toBeNull();
  });

  it('refuses a file link that points outside the root', async (ctx) => {
    if (!fileLink) return ctx.skip('creating file symlinks needs a privilege here');
    expect(await resolveInsideProject(root, 'secret-link.txt')).toBeNull();
  });

  it('refuses everything when the root itself is gone', async () => {
    expect(await resolveInsideProject(join(base, 'no such root'), 'src/queue.ts')).toBeNull();
  });
});

describe('revealReference', () => {
  const project = { path: root };
  it('shows the file in its folder, once the check passes', async () => {
    const reveal = vi.fn();
    await revealReference('abc123', 'src/queue.ts', {
      getProject: (id) => (id === 'abc123' ? project : undefined),
      reveal,
    });
    expect(reveal).toHaveBeenCalledTimes(1);
    expect(reveal.mock.calls[0][0]).toMatch(/queue\.ts$/);
  });
  it('never calls the shell for a path outside the project, or a file that is gone, and says one fixed thing', async () => {
    const reveal = vi.fn();
    const deps = { getProject: () => project, reveal };
    await expect(revealReference('abc123', '../outside/secret.txt', deps)).rejects.toThrow(NOT_IN_PROJECT);
    await expect(revealReference('abc123', `Z${COLON}${BS}secret.txt`, deps)).rejects.toThrow(NOT_IN_PROJECT);
    await expect(revealReference('abc123', 'src/deleted-since-indexing.ts', deps)).rejects.toThrow(NOT_IN_PROJECT);
    expect(reveal).not.toHaveBeenCalled();
  });
  it('rejects an unknown project', async () => {
    await expect(
      revealReference('abc123', 'src/queue.ts', { getProject: () => undefined, reveal: vi.fn() }),
    ).rejects.toThrow('Unknown project.');
  });
});
