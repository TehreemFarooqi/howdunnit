import { isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The network of the pages' session: none. What a page needs is in the app's own page folder or in the address itself.
// Main's own requests do not use this session.

/** A proxy nothing answers at. `<-loopback>` takes away the rule that lets loopback addresses go round a proxy. */
const NOWHERE = { proxyRules: 'http://127.0.0.1:1', proxyBypassRules: '<-loopback>' };

export interface PageNetwork {
  /** The folder the built pages and their assets are in. */
  pagesDir: string;
  /** True when run from the repository: the developer tools may load. */
  development: boolean;
  /** The dev server's address, when the pages come from it. */
  devUrl?: string;
}

/** Whether a page's request for `address` goes on. */
export function pageMayRequest(address: string, o: PageNetwork): boolean {
  try {
    const url = new URL(address);
    if (url.protocol === 'data:') return true;
    if (url.protocol === 'devtools:') return o.development;
    if (url.protocol === 'file:') {
      // The host is the computer the folder is on: none, or the one of a network path. `file:////host/share` has no host
      // and still names another computer: its path is outside a folder of this one.
      if (url.host !== pathToFileURL(o.pagesDir).host) return false;
      const inside = relative(o.pagesDir, fileURLToPath(url));
      return inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside);
    }
    if (!o.development || !o.devUrl) return false;
    return (url.protocol === 'http:' || url.protocol === 'ws:') && url.host === new URL(o.devUrl).host;
  } catch {
    return false;
  }
}

/**
 * Chromium looks no name up. A peer connection has the name of its server looked up before it connects, and a link element
 * can ask for a lookup, so the proxy alone would let a name leave. Call it before the app is ready. Main's own requests
 * resolve through Node and the system. The one address left as it is, 127.0.0.1, is no name. The dev server is reached by
 * name, so then nothing is set.
 */
export function refuseNameLookups(
  commandLine: { appendSwitch(name: string, value: string): void },
  o: PageNetwork,
): void {
  if (!(o.development && o.devUrl)) commandLine.appendSwitch('host-resolver-rules', 'MAP * 0.0.0.0, EXCLUDE 127.0.0.1');
}

/** The part of Electron's `Session` that is used. */
export interface PageSession {
  setProxy(config: { proxyRules: string; proxyBypassRules: string }): Promise<void>;
  webRequest: {
    onBeforeRequest(listener: (details: { url: string }, done: (response: { cancel: boolean }) => void) => void): void;
  };
}

/** Takes the network from the pages of `session`. The dev server is reached over the network, so then no proxy is set. */
export async function sealPageSession(session: PageSession, o: PageNetwork): Promise<void> {
  session.webRequest.onBeforeRequest((details, done) => done({ cancel: !pageMayRequest(details.url, o) }));
  if (!(o.development && o.devUrl)) await session.setProxy(NOWHERE);
}
