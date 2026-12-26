import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from '../../src/main/brain/index/store';
import { syncProject } from '../../src/main/brain/sync-project';
import { tempDir } from './temp';

/** A project of invented files on disk, indexed; `write` and `sync` change it afterwards. */
export async function indexedProject(files: Record<string, string>) {
  const dir = tempDir('guide-');
  mkdirSync(join(dir, 'p'));
  const write = (rel: string, text: string) => {
    mkdirSync(join(dir, 'p', rel, '..'), { recursive: true });
    writeFileSync(join(dir, 'p', rel), text);
  };
  for (const [rel, text] of Object.entries(files)) write(rel, text);
  const dbPath = join(dir, 'index.db');
  const sync = () =>
    syncProject({ projectDir: join(dir, 'p'), dbPath, claudeDir: join(dir, 'c'), cursorDir: join(dir, 'u') });
  await sync();
  const remove = (rel: string) => rmSync(join(dir, 'p', rel));
  return { write, remove, sync, dbPath };
}

export const indexedStore = async (files: Record<string, string>): Promise<Store> =>
  new Store((await indexedProject(files)).dbPath);
