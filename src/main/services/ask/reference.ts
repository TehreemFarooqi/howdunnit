import { shell } from 'electron';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, posix, resolve, win32 } from 'node:path';
import { MAX_REFERENCE_PATH_CHARS } from '../../../shared/constants';
import { isInside } from '../../brain/index/paths';
import { getProject } from '../project/projects';
import { UserFacingError } from '../../ipc/user-facing-error';

/** One fixed message for every refusal, so the window learns nothing about which check failed. */
const NOT_IN_PROJECT = 'That file is not in the project folder. It may have been moved or deleted.';

/**
 * The real path of an existing regular file inside `root`, or null. The path is a project-relative string
 * from a reference the window shows (untrusted: it can come from a hostile repo). Drive letters, colons
 * (stream names), NUL bytes, absolute and UNC forms are refused up front; the rest is resolved through the
 * real file system on both sides, so a link or junction that leaves the root, or a sibling folder that
 * merely shares the root's name prefix, is refused too. The comparison is case-insensitive.
 */
export async function resolveInsideProject(root: string, rel: string): Promise<string | null> {
  if (!rel || rel.length > MAX_REFERENCE_PATH_CHARS || rel.includes('\0') || rel.includes(':')) return null;
  if (isAbsolute(rel) || win32.isAbsolute(rel) || posix.isAbsolute(rel) || rel.startsWith('\\') || rel.startsWith('/'))
    return null;
  try {
    const realRoot = await realpath(root);
    // Either slash separates segments. On POSIX, resolve would otherwise keep "\" inside a file name.
    const real = await realpath(resolve(realRoot, rel.replaceAll('\\', '/')));
    if (!isInside(real, realRoot)) return null;
    return (await stat(real)).isFile() ? real : null;
  } catch {
    return null; // missing file, missing root, unreadable link
  }
}

export interface RevealDeps {
  getProject(id: string): { path: string } | undefined;
  reveal(path: string): void;
}

/**
 * Shows a code reference in its folder, only when it resolves inside the project. It never opens or runs
 * the file (shell.openPath would launch a .bat, .exe or .lnk). Opening the file at the line is a later
 * improvement.
 */
export async function revealReference(
  projectId: string,
  rel: string,
  deps: RevealDeps = { getProject, reveal: (p) => shell.showItemInFolder(p) },
): Promise<void> {
  const project = deps.getProject(projectId);
  if (!project) throw new UserFacingError('Unknown project.');
  const real = await resolveInsideProject(project.path, rel);
  if (!real) throw new UserFacingError(NOT_IN_PROJECT);
  deps.reveal(real);
}
