import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Every folder a test makes in the system temp folder comes from here, so it can be removed
// when the test file ends (tests/setup/temp-cleanup.ts). A folder left behind makes every later
// read of the temp folder slower, and the product reads the parents of a project.
// The list lives on globalThis because a test that resets modules gets a second copy of this file.
const KEY = Symbol.for('howdunnit.test.tempDirs');
type Holder = { [KEY]?: string[] };

function recorded(): string[] {
  const holder = globalThis as Holder;
  return (holder[KEY] ??= []);
}

export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  recorded().push(dir);
  return dir;
}

/** Removes every recorded folder. A folder that cannot be removed is named in the error: a
 * Windows removal fails when the test left a Store, a file handle or a child process open. */
export function removeTempDirs(): void {
  const dirs = recorded().splice(0);
  const failed: string[] = [];
  for (const dir of dirs) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    } catch (error) {
      failed.push(`${dir}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (failed.length > 0) {
    throw new Error(`A test left something open in its temp folder:\n${failed.join('\n')}`);
  }
}
