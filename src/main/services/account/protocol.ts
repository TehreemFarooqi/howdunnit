import { resolve } from 'node:path';

const SCHEME = 'howdunnit';

/**
 * The first launch argument that starts with `howdunnit://` exactly, or null. Any page or program can open such a link, so this only
 * picks the argument; whether it is a valid hand-back for the pending sign-in is decided by the account service. It is never logged.
 */
export function findHandBackArg(argv: readonly string[]): string | null {
  return argv.find((a) => a.startsWith(`${SCHEME}://`)) ?? null;
}

/**
 * Registers this app as the handler of `howdunnit://` for the current user. A packaged app registers itself; an unpackaged run
 * registers the Electron binary with its entry script. Returns whether the operating system accepted it.
 */
export function registerAccountProtocol(
  app: { setAsDefaultProtocolClient(protocol: string, path?: string, args?: string[]): boolean },
  rt: { isPackaged: boolean; execPath: string; argv: readonly string[] },
): boolean {
  if (rt.isPackaged) return app.setAsDefaultProtocolClient(SCHEME);
  const entry = rt.argv[1];
  // No entry script, or an option in its place (`electron --inspect`): registering that would make the system start Electron with no app.
  if (!entry || entry.startsWith('-')) return false;
  return app.setAsDefaultProtocolClient(SCHEME, rt.execPath, [resolve(entry)]);
}
