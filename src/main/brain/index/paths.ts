import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve, win32 } from 'node:path';

// v0.1 is Windows-only, so paths are compared with Windows rules on every OS
// (tests included): case-insensitive, either slash, no trailing separator.

function clean(p: string): string {
  const s = win32.normalize(p.replace(/^\\\\\?\\/, ''));
  return s.length > 3 ? s.replace(/\\+$/, '') : s;
}

/** Comparable key for a Windows path. */
export function pathKey(p: string): string {
  return clean(p).toLowerCase();
}

/** True when `p` is `root` or inside it. "C:\\app2" is not inside "C:\\app". */
export function isInside(p: string, root: string): boolean {
  const a = pathKey(p);
  const r = pathKey(root);
  return a === r || a.startsWith(r.endsWith('\\') ? r : `${r}\\`);
}

/** Claude Code's history-folder name for a path: every non-alphanumeric character becomes '-'. */
export function encodeProjectPath(p: string): string {
  return p.replace(/[^A-Za-z0-9]/g, '-');
}

/**
 * `cwd` as it would be under `root`'s Windows profile, when the two are the same path but for the profile name right
 * after the Users folder (`C:\Users\<name>\...`): `cwd` is `root` or a subfolder of it, with the identical remainder.
 * Undefined for anything else, including a root that is not below a profile folder or is a profile folder itself.
 */
export function rebaseProfile(cwd: string, root: string): string | undefined {
  const c = clean(cwd).split('\\');
  const r = clean(root).split('\\');
  const profile = (segs: string[]): boolean =>
    segs.length > 3 && /^[a-z]:$/i.test(segs[0]) && segs[1].toLowerCase() === 'users';
  if (!profile(c) || !profile(r)) return undefined;
  if (c[0].toLowerCase() !== r[0].toLowerCase() || c.length < r.length) return undefined;
  for (let i = 3; i < r.length; i++) if (c[i].toLowerCase() !== r[i].toLowerCase()) return undefined;
  return [clean(root), ...c.slice(r.length)].join('\\');
}

/** `p` and its ancestors, closest first, up to the drive root. */
export function selfAndAncestors(p: string): string[] {
  const out: string[] = [];
  let cur = clean(p);
  for (;;) {
    out.push(cur);
    const parent = win32.dirname(cur);
    if (parent === cur) return out;
    cur = parent;
  }
}

/** Last path segment, lower case. */
export function leafName(p: string): string {
  return win32.basename(clean(p)).toLowerCase();
}

/**
 * A project's identity: 16 hex characters of the SHA-1 of its absolute, comparable path. The app and `npm run brain` both name a
 * project's index file with it, so a folder given as "." or with a trailing slash is the same project as its full path.
 */
export function projectId(dir: string): string {
  // win32.isAbsolute also accepts a rooted path with no drive (`\work\app`), which would hash alike on every drive; only a drive path or a UNC path is complete as typed.
  const full = /^[A-Za-z]:[\\/]|^[\\/]{2}/.test(dir) ? dir : resolve(dir);
  return createHash('sha1').update(pathKey(full)).digest('hex').slice(0, 16);
}

/** Default index file: one per project under %APPDATA%\howdunnit\projects (the app's userData folder). */
export function defaultIndexPath(projectDir: string): string {
  const base = process.env.APPDATA ?? join(homedir(), '.config');
  return join(base, 'howdunnit', 'projects', `${projectId(projectDir)}.db`);
}
