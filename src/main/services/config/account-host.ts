import { app } from 'electron';
import { BUILT_SERVER_ORIGIN } from '../../../shared/flavour';
import { DEFAULT_SERVER_ORIGIN } from '../../../shared/server-origin';

interface HostRuntime {
  isPackaged: boolean;
  env: NodeJS.ProcessEnv;
}

/**
 * The account server, as a normalised origin. Fixed in a packaged build, as the build set it (the Store default, or a staging address given
 * at build time); an unpackaged build (laptop, staging) may name another bare http(s) origin. Config, not llm/: it reads `app.isPackaged`, and services/llm/ imports no Electron.
 */
export function accountHost(rt: HostRuntime = { isPackaged: app.isPackaged, env: process.env }): string {
  const fixed = BUILT_SERVER_ORIGIN ?? DEFAULT_SERVER_ORIGIN;
  if (rt.isPackaged) return fixed;
  const raw = rt.env.HOWDUNNIT_SERVER_URL;
  if (!raw) return fixed;
  try {
    const u = new URL(raw);
    const bare = (u.pathname === '/' || u.pathname === '') && !u.search && !u.hash && !u.username && !u.password;
    return (u.protocol === 'https:' || u.protocol === 'http:') && bare ? u.origin : fixed;
  } catch {
    return fixed;
  }
}
