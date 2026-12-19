import { posix } from 'node:path';

export type X11RelaunchPlan =
  | { relaunch: false }
  | { relaunch: true; mode: 'relaunch'; args: string[] }
  | { relaunch: true; mode: 'spawn'; execPath: string; args: string[] };

export interface X11RelaunchDeps {
  env: NodeJS.ProcessEnv;
  spawn: (
    command: string,
    args: readonly string[],
    options: { detached: true; stdio: 'ignore'; env: NodeJS.ProcessEnv },
  ) => { unref(): void; on?(event: 'error', listener: (err: Error) => void): unknown };
  relaunch: (options: { args: string[] }) => void;
  exit: (code: number) => void;
}

function ozoneRequested(argv: readonly string[]): boolean {
  return argv.some((arg) => arg === '--ozone-platform' || arg.startsWith('--ozone-platform='));
}

function onWayland(env: NodeJS.ProcessEnv): boolean {
  return (env.WAYLAND_DISPLAY ?? '') !== '' || env.XDG_SESSION_TYPE === 'wayland';
}

/** Compares real paths: `execPath` arrives with its links resolved, `APPDIR` as the AppImage runtime built it. */
function isInsideAppDir(
  execPath: string | undefined,
  appDir: string | undefined,
  realpath: (path: string) => string,
): boolean {
  if (!execPath || !appDir) return false;
  if (!posix.isAbsolute(execPath) || !posix.isAbsolute(appDir)) return false;
  let root: string;
  let exe: string;
  try {
    root = posix.resolve(realpath(appDir));
    exe = posix.resolve(realpath(execPath));
  } catch {
    return false;
  }
  if (root === '/') return false;
  const rel = posix.relative(root, exe);
  return rel !== '' && !rel.startsWith('..') && !posix.isAbsolute(rel);
}

/**
 * A packaged Linux launch on a Wayland session, with an X display available, starts again under XWayland.
 * Electron reads `--ozone-platform` before the main script, so the switch has to be on the command line.
 * An unpackaged launch (`npm run dev`), an end-to-end run, a launch that already asked for a platform,
 * a session with no DISPLAY, and the relaunch itself are left alone. An AppImage spawns its own
 * `APPIMAGE` file directly (only when `APPDIR` is set and `execPath` is inside it, so a `.deb` started
 * from an AppImage editor's terminal never relaunches the editor); other installs use `app.relaunch`.
 */
export function x11RelaunchPlan(input: {
  platform: string;
  packaged: boolean;
  e2e: boolean;
  argv: readonly string[];
  env: NodeJS.ProcessEnv;
  execPath?: string;
  /** Resolves links in a path (`fs.realpathSync`); throws when the path cannot be read. */
  realpath?: (path: string) => string;
}): X11RelaunchPlan {
  if (input.platform !== 'linux' || !input.packaged || input.e2e) return { relaunch: false };
  if (!onWayland(input.env) || (input.env.DISPLAY ?? '') === '') return { relaunch: false };
  if (ozoneRequested(input.argv) || (input.env.HOWDUNNIT_X11_RELAUNCHED ?? '') !== '') return { relaunch: false };
  const args = [...input.argv.slice(1), '--ozone-platform=x11'];
  const image = input.env.APPIMAGE;
  if (
    typeof image === 'string' &&
    image !== '' &&
    isInsideAppDir(input.execPath, input.env.APPDIR, input.realpath ?? ((path) => path))
  ) {
    return { relaunch: true, mode: 'spawn', execPath: image, args };
  }
  return { relaunch: true, mode: 'relaunch', args };
}

/** Runs an XWayland relaunch plan. Spawns AppImages detached because their FUSE mount exits with the parent. */
export function runX11Relaunch(plan: X11RelaunchPlan, deps: X11RelaunchDeps): boolean {
  if (!plan.relaunch) return false;
  if (plan.mode === 'spawn') {
    const child = deps.spawn(plan.execPath, plan.args, {
      detached: true,
      stdio: 'ignore',
      env: { ...deps.env, HOWDUNNIT_X11_RELAUNCHED: '1' },
    });
    child.on?.('error', () => undefined);
    child.unref();
    deps.exit(0);
    return true;
  }
  deps.env.HOWDUNNIT_X11_RELAUNCHED = '1';
  deps.relaunch({ args: plan.args });
  deps.exit(0);
  return true;
}
