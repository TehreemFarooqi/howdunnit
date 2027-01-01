import { app, dialog, type BrowserWindow } from 'electron';
import { randomBytes } from 'node:crypto';
import { existsSync, rmSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { ProjectEntry, ProjectInfo } from '../../../shared/types';
import { INDEX_DAMAGED, OTHER_VERSION, storedCoverageSummary } from '../../brain/index/coverage';
import { isDamaged } from '../../brain/model/errors';
import { IndexSchemaError, Store } from '../../brain/index/store';
import { projectId, rulesFor } from '../../brain/index/paths';
import { projectEntry } from '../../../shared/settings-schema';
import { isIndexing } from './indexer';
import { stopSemanticSync } from '../notes/semantic-sync';
import { lookups } from '../lookup/lookups';
import { settings } from '../config/settings';
import { UserFacingError } from '../../ipc/user-facing-error';
import { MSG_FOLDER_UNREADABLE } from './project-connect';

const ID = /^[\w-]+$/;
const MAX_PROJECTS = 50;

/** Where a project's index lives: always a file directly inside userData/projects. */
export function indexPathFor(id: string): string {
  if (!ID.test(id)) throw new Error('Invalid project id.');
  return join(app.getPath('userData'), 'projects', `${id}.db`);
}

export function getProject(id: string): ProjectEntry | undefined {
  return settings()
    .get()
    .projects.find((p) => p.id === id);
}

/** What an index file holds: a current index of the code, a layout this version does not open, damage, or none of these. */
function indexIn(db: string): 'current' | 'other-version' | 'damaged' | null {
  if (!existsSync(db)) return null;
  let store: Store | undefined;
  try {
    store = new Store(db);
    return store.fileTable.hasCurrentFileIndex() ? 'current' : null;
  } catch (err) {
    if (err instanceof IndexSchemaError) return 'other-version';
    return isDamaged(err) ? 'damaged' : null;
  } finally {
    try {
      store?.close();
    } catch {
      // Nothing useful to do with a failed close.
    }
  }
}

/**
 * The project if it is on the list and its folder has been read (it has a current index): the same test the build uses for "Prepare the project
 * first." Null for an unknown project, one with no index file, and one whose reading did not finish.
 */
export function readProject(id: string): ProjectEntry | null {
  const project = getProject(id);
  if (!project || !ID.test(id)) return null;
  return indexIn(indexPathFor(id)) === 'current' ? project : null;
}

const isFolder = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

export function listProjects(): ProjectInfo[] {
  const s = settings().get();
  return s.projects.map(({ accountProject: _, ...p }) => {
    const db = indexPathFor(p.id);
    const summary = storedCoverageSummary(db);
    const index = indexIn(db);
    return {
      ...p,
      // A summary alone is not enough: a read that could not list the code, or a full re-read that did not end, leaves one.
      indexed: summary !== null && index === 'current',
      ...(index === 'other-version' ? { indexProblem: OTHER_VERSION } : {}),
      ...(index === 'damaged' ? { indexProblem: INDEX_DAMAGED } : {}),
      hasIndexFile: existsSync(db),
      summary,
      active: p.id === s.activeProjectId,
      folderExists: isFolder(p.path),
      indexing: isIndexing(p.id),
    };
  });
}

export function addProject(path: string): ProjectEntry {
  // The raw string, before resolve turns a relative path or a `..` segment into some other folder.
  if (!rulesFor(process.platform).isAbsoluteProjectPath(path)) throw new UserFacingError('That folder cannot be used.');
  const full = resolve(path);
  if (!isFolder(full)) throw new UserFacingError(MSG_FOLDER_UNREADABLE);
  const id = projectId(full);
  const known = settings().get().projects;
  const existing = known.find((p) => p.id === id);
  if (!existing && known.length + settings().foreignCount() >= MAX_PROJECTS) {
    throw new UserFacingError('Too many projects.');
  }
  const entry = existing ?? { id, name: (basename(full) || full).slice(0, 200), path: full };
  if (!projectEntry.safeParse(entry).success) throw new UserFacingError('That folder cannot be used.');
  settings().set({ projects: [...known.filter((p) => p.id !== id), entry], activeProjectId: id });
  return entry;
}

/** The project's number with the account, if one has been made. It stays with the list entry, not in the index. */
export function accountProjectOf(id: string): string | null {
  return getProject(id)?.accountProject ?? null;
}

/** That number, made now if the project has none; null for a project that is not on the list. */
export function accountProjectNumber(id: string): string | null {
  const projects = settings().get().projects;
  const project = projects.find((p) => p.id === id);
  if (!project) return null;
  if (project.accountProject) return project.accountProject;
  const accountProject = randomBytes(16).toString('hex');
  settings().set({ projects: projects.map((p) => (p.id === id ? { ...p, accountProject } : p)) });
  return accountProject;
}

/** The account holds no place for this project: its number is dropped, and made anew by its next run. */
export function forgetAccountProject(id: string): void {
  const projects = settings().get().projects;
  if (!projects.some((p) => p.id === id && p.accountProject)) return;
  settings().set({
    projects: projects.map(({ accountProject, ...p }) => (p.id === id ? p : { ...p, accountProject })),
  });
}

export function setActiveProject(id: string): void {
  if (!getProject(id)) throw new UserFacingError('Unknown project.');
  settings().set({ activeProjectId: id });
}

/** Shown when an index is deleted while it is being written. */
export const DELETE_WHILE_INDEXING = 'Wait for indexing to finish, or cancel it, first.';

/** Removes the project's database and its WAL files. The project stays in the list. */
export function deleteIndex(id: string): void {
  if (!getProject(id)) throw new UserFacingError('Unknown project.');
  if (isIndexing(id)) throw new UserFacingError(DELETE_WHILE_INDEXING);
  const db = indexPathFor(id);
  // A background vector sync of this index ends at its next batch and closes its store; until then the removal below may
  // report "in use", and the user tries again.
  stopSemanticSync(db);
  lookups.drop(db);
  try {
    for (const file of [`${db}-wal`, `${db}-shm`, db]) rmSync(file, { force: true });
  } catch {
    throw new UserFacingError('The index is in use. Try again in a moment.');
  }
}

/** The one sentence for a removal that must wait: the project is being read or prepared, or a meeting runs. */
export const STOP_WORK_FIRST = 'Stop the work on this project first.';

/**
 * Takes the project off the list and deletes its index and project notes (they live in the index file) from this PC.
 * The folder itself is never touched. Whether a build or a meeting is running is the caller's to check; indexing is checked here.
 */
export function removeProject(id: string): void {
  if (!getProject(id)) throw new UserFacingError('Unknown project.');
  if (isIndexing(id)) throw new UserFacingError(STOP_WORK_FIRST);
  deleteIndex(id); // also asks a running vector sync of this index to stop
  const s = settings().get();
  settings().set({
    projects: s.projects.filter((p) => p.id !== id),
    ...(s.activeProjectId === id ? { activeProjectId: null } : {}),
  });
}

/**
 * The OS folder dialog runs here, in main. The window only ever learns the id. `pickFolder`, when it returns a folder, stands in for the
 * dialog (a test build gives one; the app does not).
 */
export async function pickProject(
  parent: BrowserWindow | null,
  pickFolder?: () => string | null,
): Promise<ProjectInfo | null> {
  let chosen = pickFolder?.() ?? null;
  if (!chosen) {
    const options = { properties: ['openDirectory' as const] };
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths[0]) return null;
    chosen = result.filePaths[0];
  }
  const entry = addProject(chosen);
  return listProjects().find((p) => p.id === entry.id) ?? null;
}
