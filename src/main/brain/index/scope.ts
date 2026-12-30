import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { posix, win32 } from 'node:path';
import { isWin32Shaped, posixRules } from './path-rules';
import { encodeProjectPath, isInside, pathKey } from './paths';

// A shell word (quoted and bare parts with no space between), or a run of separators that starts a new command.
// Parentheses group arguments in PowerShell and scripts, so they separate words but don't start a command.
const WORD = /((?:"[^"]*"|'[^']*'|\\ |[^\s"'<>|;&()])+)|([|;&\r\n]+)/g;
const QUOTED = /"([^"]*)"|'([^']*)'/g;
// ~, $VAR, ${VAR}, $env:VAR or %VAR% at the start of a path, alone or before a separator.
const VAR = /^(?:~|\$\{?([A-Za-z_]\w*)\}?|\$env:([A-Za-z_]\w*)|%([A-Za-z_]\w*)%)(?=[\\/]|$)/i;
// A drive, UNC (\\server\share or //server/share), Git Bash drive (/c/...) or Git Bash temp (/tmp) path. A lone
// "/X" is a switch. A UNC server name has 2+ characters, so escapes in code ("\\n", "\\r\\n") are not servers.
const ABSOLUTE =
  /^(?:[a-zA-Z]:[\\/]|\\\\[A-Za-z0-9][\w.-]+\\[\w.$-]|\/\/[A-Za-z0-9][\w.-]+\/[\w.$-]|\/[a-zA-Z]\/|\/tmp(?:\/|$))/;
const LONG_PATH = /^\\\\\?\\/;
const CLIMBS = /(?:^|[\\/])\.\.(?:[\\/]|$)/;
const CD = /^(?:cd|pushd|chdir|set-location|sl)$/i;
const LOOP = /^(?:for|foreach|read)$/i;
const DECLARE = /^(?:export|declare|local|readonly|typeset|set)$/i;
const SHELL_ASSIGN = /^([A-Za-z_]\w*)=(.*)$/s;
const PS_ASSIGN = /^\$([A-Za-z_]\w*)=(.*)$/s;
const PS_VAR = /^\$([A-Za-z_]\w*)$/;
// Running a binary isn't reading another project, and installed programs aren't projects. Anchored to the real
// locations; ProgramData is left out because build servers keep other projects' workspaces there.
const BINARY = /\.(?:exe|com)$/i;
const PROGRAMS =
  /^[a-z]:\\(?:program files(?: \(x86\))?|windows)\\|^[a-z]:\\users\\[^\\]+\\appdata\\(?:local\\(?:programs|microsoft\\winget|microsoft\\windowsapps)|roaming\\npm)\\/;
// Install folders whose tool output is kept. A wider list keeps more. /usr/local and /opt/homebrew only keep
// their program trees (bin, sbin, lib, libexec, include, share, Cellar, opt). src, var and the rest stay outside.
const POSIX_PROGRAMS =
  /^\/(?:usr\/(?:bin|lib|local\/(?:bin|sbin|lib|libexec|include|share|Cellar|opt))|bin|sbin|opt\/homebrew\/(?:bin|sbin|lib|libexec|include|share|Cellar|opt)|Applications)(?:\/|$)/;
// A slash path with a real first segment. A lone "/X" stays a switch, as on Windows.
const POSIX_ABSOLUTE = /^\/(?:[^/]{2,}|[^/]+\/)/;
const PROFILE_TEMP = /^[a-z]:\\users\\[^\\]+\\appdata\\local\\temp$/;
const CLAUDE_TEMP = /^(.*?)\\claude\\([^\\]+)(?:\\([^\\]+))?/;
const HEREDOC = /(?<!<)<<(?!<)-?[ \t]*(['"]?)([A-Za-z_][\w.-]*)\1/g;
const HERE_STRING = /@(['"])[ \t]*$/;

/** Where relative paths resolve, and the variables the command has set so far. */
interface Ctx {
  base: string;
  vars: Map<string, string>;
}

/** How one command resolves paths. Win32 is the resolver this file always used. */
interface ScopePath {
  absolute(token: string): boolean;
  resolve(token: string, ctx: Ctx): string | undefined;
  isAbsolute(p: string): boolean;
}

const unquote = (word: string): string =>
  word.replace(QUOTED, (_, a: string | undefined, b: string | undefined) => a ?? b ?? '').replace(/\\ /g, ' ');

/** A Windows path for a path as a shell or script writes it, or undefined under a variable nobody set. */
function toWindows(token: string, ctx: Ctx): string | undefined {
  let s = token.replace(LONG_PATH, '').replace(/(?<=.{3})[,;:)\]}>]+$/, ''); // punctuation after a path in code
  const v = VAR.exec(s);
  if (v) {
    const name = v[1] ?? v[2] ?? v[3];
    const upper = name?.toUpperCase();
    const value =
      name === undefined
        ? homedir()
        : upper === 'PWD' || upper === 'CLAUDE_PROJECT_DIR'
          ? ctx.base
          : (ctx.vars.get(name) ?? (upper === 'HOME' ? (process.env.HOME ?? homedir()) : process.env[upper ?? '']));
    if (value === undefined) return undefined;
    s = value + s.slice(v[0].length);
  }
  const bash = /^\/([a-zA-Z])(?:\/(.*))?$/s.exec(s);
  if (bash) s = `${bash[1].toUpperCase()}:\\${bash[2] ?? ''}`;
  else if (/^\/tmp(?:\/|$)/.test(s)) s = tmpdir() + s.slice(4);
  else if (/^\/\/[^/]/.test(s)) s = `\\\\${s.slice(2)}`;
  return win32.resolve(ctx.base, s);
}

/** A variable's value on a POSIX host. `~` and `$HOME` use HOME, and an unset HOME is not guessed. */
function posixValue(name: string | undefined, ctx: Ctx): string | undefined {
  if (name === undefined) return ctx.vars.has('HOME') ? ctx.vars.get('HOME') : process.env.HOME;
  if (ctx.vars.has(name)) return ctx.vars.get(name);
  const upper = name.toUpperCase();
  if (upper === 'PWD' || upper === 'CLAUDE_PROJECT_DIR') return ctx.base;
  if (process.env[name] !== undefined) return process.env[name];
  return upper === 'HOME' ? process.env.HOME : undefined;
}

/** A POSIX path for a path as a shell writes it, or undefined under a variable nobody set. */
function toPosix(token: string, ctx: Ctx): string | undefined {
  let s = token.replace(/(?<=.{3})[,;:)\]}>]+$/, '');
  const v = VAR.exec(s);
  if (v) {
    const value = posixValue(v[1] ?? v[2] ?? v[3], ctx);
    if (value === undefined) return undefined;
    s = value + s.slice(v[0].length);
  }
  if (isWin32Shaped(s)) return toWindows(s, { base: ctx.base, vars: ctx.vars });
  return posix.resolve(ctx.base, s);
}

const win32Paths: ScopePath = {
  absolute: (token) => ABSOLUTE.test(token),
  resolve: (token, ctx) => toWindows(token, ctx),
  isAbsolute: (p) => win32.isAbsolute(p),
};

const posixPaths: ScopePath = {
  absolute: (token) => POSIX_ABSOLUTE.test(token) || isWin32Shaped(token),
  resolve: (token, ctx) => (isWin32Shaped(token) ? toWindows(token, ctx) : toPosix(token, ctx)),
  isAbsolute: (p) => (isWin32Shaped(p) ? win32.isAbsolute(p) : posix.isAbsolute(p)),
};

/**
 * A slash path uses the POSIX resolver on every host. Git Bash `/c/...` and `/tmp` stay on the Windows resolver,
 * because that runs only when the path or the cwd is a drive or UNC string, which is how those tokens appear.
 */
function usePosix(p: string, cwd: string): boolean {
  if (isWin32Shaped(p) || isWin32Shaped(cwd)) return false;
  const slash = (s: string): boolean => s.startsWith('/') && !s.startsWith('//');
  return slash(p) || slash(cwd);
}

/**
 * The path a token names, resolved. Script text counts only absolute paths: its ".." are imports. A path under a
 * variable nobody set is returned as written, so outsidePath treats it as outside rather than guessing.
 */
function asPath(word: string, ctx: Ctx, shell: boolean, sp: ScopePath): string | undefined {
  const token = word.replace(LONG_PATH, '');
  const v = VAR.exec(token);
  if (!sp.absolute(token) && !v && !(shell && CLIMBS.test(token))) return undefined;
  const p = sp.resolve(token, ctx);
  if (!p) return v && token.length > v[0].length ? token : undefined;
  return BINARY.test(p) ? undefined : p;
}

/** Records a variable the command sets; its value counts as a path it reaches if it is one. */
function assign(name: string, raw: string, ctx: Ctx, shell: boolean, out: string[], sp: ScopePath): void {
  const p = asPath(raw, ctx, shell, sp);
  if (p) out.push(p);
  if (p && sp.isAbsolute(p)) ctx.vars.set(name, p);
  else if (VAR.test(raw))
    ctx.vars.delete(name); // set from a variable nobody set: still unknown
  else ctx.vars.set(name, raw);
}

/** The command line without heredoc and here-string bodies, and those bodies (script or file text) apart. */
function splitBodies(command: string): { line: string; bodies: string[] } {
  const lines = command.split(/\r?\n/);
  const kept: string[] = [];
  const bodies: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    kept.push(lines[i]);
    const ends = [...lines[i].matchAll(HEREDOC)].map((m) => ({ end: m[2], here: false }));
    const ps = HERE_STRING.exec(lines[i]);
    if (ps) ends.push({ end: `${ps[1]}@`, here: true });
    for (const { end, here } of ends) {
      const body: string[] = [];
      for (i++; i < lines.length; i++) {
        const l = lines[i];
        if (here ? l.trimStart().startsWith(end) : l.replace(/^\t+/, '').trimEnd() === end) break;
        body.push(l);
      }
      bodies.push(body.join('\n'));
    }
  }
  return { line: kept.join('\n'), bodies };
}

/**
 * Collects the paths in shell text (`shell`) or script text. In shell text the first word of each command is the
 * program it runs, not something it reads; `cd` moves the folder later relative paths resolve against; variables
 * the command sets (X=..., export X=..., $x = ..., loop variables) are followed. Quoted text that isn't a path (an
 * inline script, a -Command string) is read as script text.
 */
function scan(text: string, ctx: Ctx, shell: boolean, out: string[], sp: ScopePath): void {
  const words = [...text.matchAll(WORD)];
  let first = true;
  let mode: 'arg' | 'cd' | 'loop' | 'declare' = 'arg';
  for (let i = 0; i < words.length; i++) {
    const m = words[i];
    if (m[2]) {
      first = true;
      mode = 'arg';
      continue;
    }
    const value = unquote(m[1]);
    // PowerShell sets variables anywhere: $x = value, or $x=value.
    const ps = PS_ASSIGN.exec(value);
    if (ps) {
      assign(ps[1], ps[2], ctx, shell, out, sp);
      continue;
    }
    const psVar = PS_VAR.exec(value);
    if (psVar && words[i + 1]?.[1] === '=' && words[i + 2]?.[1]) {
      assign(psVar[1], unquote(words[i + 2][1]), ctx, shell, out, sp);
      i += 2;
      continue;
    }
    if (shell && first) {
      const sh = SHELL_ASSIGN.exec(value);
      if (sh) {
        assign(sh[1], sh[2], ctx, shell, out, sp);
        continue; // X=... then the program
      }
      first = false;
      mode = CD.test(value) ? 'cd' : LOOP.test(value) ? 'loop' : DECLARE.test(value) ? 'declare' : 'arg';
      continue;
    }
    if (mode === 'loop') {
      if (value.startsWith('-')) continue; // read -r
      const name = /^\$?([A-Za-z_]\w*)$/.exec(value);
      if (name) ctx.vars.set(name[1], '.'); // an item the loop goes over: whatever it names is checked where it is listed
      mode = 'arg';
      continue;
    }
    if (mode === 'declare') {
      const sh = SHELL_ASSIGN.exec(value);
      if (sh) {
        assign(sh[1], sh[2], ctx, shell, out, sp);
        continue;
      }
    }
    if (mode === 'cd') {
      if (/^[-/][A-Za-z]/.test(value) && !sp.absolute(value)) continue; // cd -L, cd /d, Set-Location -Path
      mode = 'arg';
      const target = asPath(value, ctx, true, sp) ?? sp.resolve(value, ctx);
      if (target) {
        out.push(target);
        if (sp.isAbsolute(target)) ctx.base = target;
      }
      continue;
    }
    const eq = value.indexOf('=');
    const candidate = eq > 0 && !/[\\/]/.test(value.slice(0, eq)) ? value.slice(eq + 1) : value;
    const p = asPath(candidate, ctx, shell, sp);
    if (p) out.push(p);
    else {
      // A quoted part after a prefix (r"C:\a b", f'...') may itself be a path with spaces; otherwise it is script text.
      for (const q of [...m[1].matchAll(QUOTED)].map((x) => x[1] ?? x[2] ?? '')) {
        const qp = asPath(q, ctx, false, sp);
        if (qp) out.push(qp);
        else scan(q, { base: ctx.base, vars: ctx.vars }, false, out, sp);
      }
    }
  }
}

/**
 * Paths a shell command reaches, resolved against `cwd` and any `cd` inside it: arguments, option values,
 * assignments, paths inside inline scripts and heredoc bodies, and variable paths. Quoted or escaped paths with
 * spaces ("OneDrive - Org") stay whole. Programs it runs are not counted. A path under a variable that neither the
 * command nor this machine sets is returned as written.
 */
export function commandPaths(command: string, cwd: string): string[] {
  const out: string[] = [];
  const ctx: Ctx = {
    base: cwd,
    vars: new Map([
      ['_', '.'],
      ['PSItem', '.'],
    ]),
  };
  const sp = usePosix(cwd, cwd) ? posixPaths : win32Paths;
  const { line, bodies } = splitBodies(command);
  scan(line, ctx, true, out, sp);
  for (const b of bodies) scan(b, { base: ctx.base, vars: ctx.vars }, false, out, sp);
  return out;
}

export interface ScopeOptions {
  /** Folders inside the project the session worked in: Claude Code names their temp folders too. */
  sessionDirs?: string[];
  /** The session's id, and its parent's for a subagent: its own temp folder is always its own. */
  sessionIds?: string[];
  /** Encoded names that another existing folder shares (see sharedNames): there only the own temp folder counts. */
  sharedNames?: string[];
}

/**
 * True unless the path is inside a project root, an installed-programs folder, or Claude Code's temp folder for a
 * root (%TEMP%\claude\<encoded folder>\<session>\...), where sessions keep scratch files and task output. A path
 * that can't be resolved here (under a variable nobody set) is uncertain, so it counts as outside.
 */
export function outsidePath(p: string, cwd: string, roots: string[], o: ScopeOptions = {}): boolean {
  if (usePosix(p, cwd)) return outsidePosix(p, cwd, roots, o);
  const abs = toWindows(p, { base: cwd, vars: new Map() });
  if (!abs) return true;
  if (roots.some((r) => isInside(abs, r))) return false;
  const key = pathKey(abs);
  if (PROGRAMS.test(`${key}\\`)) return false;
  const t = CLAUDE_TEMP.exec(key);
  if (!t || !(PROFILE_TEMP.test(t[1]) || t[1] === pathKey(tmpdir()))) return true;
  // Claude Code makes such a folder for a project on Windows only, and sharedNames looks for twins of those only.
  const names = [...roots, ...(o.sessionDirs ?? [])]
    .filter((r) => !usePosix(r, r))
    .map((r) => encodeProjectPath(r).toLowerCase());
  if (!names.includes(t[2])) return true;
  // Windows only: this compare is case-insensitive because the temp-path key is already lower case. A POSIX
  // temp-folder rule must compare these names with their case kept.
  if (!(o.sharedNames ?? []).some((n) => n.toLowerCase() === t[2])) return false;
  return !(t[3] && (o.sessionIds ?? []).some((id) => id.toLowerCase() === t[3]));
}

/** Null and the standard streams are not project files. A redirect such as `2>/dev/null` must not count as outside. */
function harmlessDevice(abs: string): boolean {
  return (
    abs === '/dev/null' ||
    abs === '/dev/stdin' ||
    abs === '/dev/stdout' ||
    abs === '/dev/stderr' ||
    /^\/dev\/fd\/\d+$/.test(abs)
  );
}

/**
 * POSIX twin of outsidePath. Claude Code's session temp folder on macOS and Linux is not known, so a path that is
 * not inside a root and not an install folder is outside.
 */
function outsidePosix(p: string, cwd: string, roots: string[], o: ScopeOptions): boolean {
  const abs = toPosix(p, { base: cwd, vars: new Map() });
  if (!abs) return true;
  if (isWin32Shaped(abs)) return outsidePath(abs, abs, roots, o);
  if (harmlessDevice(abs)) return false;
  if (roots.some((r) => posixRules.isInside(abs, r))) return false;
  if (POSIX_PROGRAMS.test(posixRules.key(abs))) return false;
  return true;
}

/**
 * Encoded names (Claude Code's folder names) of roots that another existing folder would get too, such as
 * C:\work\example_app beside C:\work\example-app. Under those names, other sessions' temp folders can't be told apart.
 * Only Windows projects are looked at: outsidePath judges no other by such a name, and on macOS listing the folder beside a
 * project would make the system ask for the whole Desktop or Documents folder.
 */
export async function sharedNames(
  roots: string[],
  list: (dir: string) => Promise<string[]> = readdir,
): Promise<string[]> {
  const out = new Set<string>();
  for (const root of roots) {
    if (!usePosix(root, root)) await sharedWin32(root, list, out);
  }
  return [...out];
}

async function sharedWin32(root: string, list: (dir: string) => Promise<string[]>, out: Set<string>): Promise<void> {
  let dir = win32.resolve(root);
  let below = '';
  for (let parent = win32.dirname(dir); parent !== dir; dir = parent, parent = win32.dirname(dir)) {
    const leaf = win32.basename(dir);
    const enc = encodeProjectPath(leaf).toLowerCase();
    let siblings: string[] = [];
    // The encoding keeps the length and changes only characters other than letters and digits, so a name made of those has no twin but its own case, which is the same folder on Windows.
    if (/[^A-Za-z0-9]/.test(leaf)) {
      try {
        siblings = await list(parent);
      } catch {
        // an unreadable folder gives no evidence either way
      }
    }
    const twin = siblings.some(
      (n) =>
        n.toLowerCase() !== leaf.toLowerCase() &&
        encodeProjectPath(n).toLowerCase() === enc &&
        existsSync(win32.join(parent, n, below)),
    );
    if (twin) {
      out.add(encodeProjectPath(win32.resolve(root)).toLowerCase());
      break;
    }
    below = below ? win32.join(leaf, below) : leaf;
  }
}
