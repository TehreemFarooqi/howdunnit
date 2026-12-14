import { app } from 'electron';
import { howdunnitSpec } from '../../../shared/provider-specs/howdunnit';

interface HostRuntime {
  isPackaged: boolean;
  env: NodeJS.ProcessEnv;
}

/**
 * The account server, as a normalised origin. Fixed in a packaged build; an unpackaged build (laptop, staging) may name another
 * bare http(s) origin. Config, not llm/: it reads `app.isPackaged`, and services/llm/ imports no Electron.
 */
export function accountHost(rt: HostRuntime = { isPackaged: app.isPackaged, env: process.env }): string {
  const fixed = new URL(howdunnitSpec.host).origin;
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
