import { resolve } from 'node:path';
import { defaultIndexPath } from './index/paths';

/** The project folder and index file a CLI command works on: the folder as a full path, and `--db` or the app's default file for it. */
export function resolveTarget(given: string, db?: string): { dir: string; dbPath: string } {
  const dir = resolve(given);
  return { dir, dbPath: db ?? defaultIndexPath(dir) };
}
