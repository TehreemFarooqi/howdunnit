import { readdir, stat } from 'node:fs/promises';
import type { SourceFs } from '../../src/main/brain/index/sources/claude-code';

/** The real file system, except that listing or reading the named paths fails with the given error code. The map can change between calls. */
export function failingFs(fails: Record<string, string>): SourceFs {
  const check = (p: unknown): void => {
    const code = fails[String(p)];
    if (code) throw Object.assign(new Error(`${code}: simulated`), { code });
  };
  return {
    readdir: ((p: unknown, o?: unknown) => (check(p), readdir(p as string, o as never))) as SourceFs['readdir'],
    stat: ((p: unknown) => (check(p), stat(p as string))) as SourceFs['stat'],
  };
}
