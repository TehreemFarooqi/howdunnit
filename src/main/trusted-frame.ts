import { fileURLToPath, pathToFileURL } from 'node:url';
import { isAbsolute, relative } from 'node:path';

// The pure rule for "one of our own pages", shared by the IPC layer and the window permission handlers. No Electron here.

export interface SenderPolicy {
  /** Origin of the electron-vite dev server; null in packaged builds. */
  devOrigin: string | null;
  /** Absolute folder holding the built pages (out/renderer). */
  rendererDir: string;
}

export interface FrameLike {
  url: string;
  parent: unknown | null;
}

/** The dev server's origin, only for an http(s) URL; file:, data: and other opaque origins are never trusted. */
export function devOriginOf(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin === 'null' ? null : url.origin;
  } catch {
    return null;
  }
}

export function isTrustedFrame(frame: FrameLike | null | undefined, policy: SenderPolicy): boolean {
  if (!frame || frame.parent !== null) return false; // top-level frames only
  let url: URL;
  try {
    url = new URL(frame.url);
  } catch {
    return false;
  }
  if (url.protocol === 'file:') {
    // The host says which computer: none, or the one of the network path the app lies on.
    if (url.host !== pathToFileURL(policy.rendererDir).host) return false;
    let path: string;
    try {
      path = fileURLToPath(url); // URL parsing has already collapsed ".." segments
    } catch {
      return false;
    }
    const rel = relative(policy.rendererDir, path);
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
  }
  return policy.devOrigin !== null && url.origin === policy.devOrigin;
}

/**
 * A top-level page of ours, judged from the URL and security origin Electron reports for a permission request.
 * The origin, when given, must agree with the URL (a file: page reports `file://` or "null").
 */
export function isTrustedPage(
  url: string | undefined,
  securityOrigin: string | undefined,
  policy: SenderPolicy | undefined,
): boolean {
  if (!url || !policy || !isTrustedFrame({ url, parent: null }, policy)) return false;
  if (securityOrigin === undefined) return true;
  try {
    const page = new URL(url);
    if (page.protocol === 'file:') return securityOrigin === 'null' || new URL(securityOrigin).protocol === 'file:';
    return new URL(securityOrigin).origin === page.origin;
  } catch {
    return false;
  }
}
