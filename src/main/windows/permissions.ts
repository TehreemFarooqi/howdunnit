import type { Session } from 'electron';
import { isTrustedPage, type SenderPolicy } from '../trusted-frame';

// Deny by default: no camera, notifications or device access for any page. Two exceptions, both for the top-level frame of one of our own
// pages, and only for the overlay while the meeting service says a meeting is listening, or for the hidden audio test window while it exists:
// display capture, which Electron needs for loopback audio, and audio-only media (the microphone). The gate is
// injected so this file knows nothing about meetings.

export interface CaptureGate {
  allowed(webContentsId: number | null): boolean;
}

const NO_CAPTURE: CaptureGate = { allowed: () => false };

type Details =
  | {
      isMainFrame?: boolean;
      requestingUrl?: string;
      securityOrigin?: string;
      mediaTypes?: string[];
      mediaType?: string;
    }
  | undefined;

// The request handler gets `mediaTypes` (a list); the check handler gets `mediaType` (one value). Audio only: camera,
// audio plus video, unknown and a missing or empty list are all refused.
function audioOnly(details: Details): boolean {
  if (details?.mediaTypes !== undefined)
    return details.mediaTypes.length > 0 && details.mediaTypes.every((t) => t === 'audio');
  return details?.mediaType === 'audio';
}

// `pages` says which URLs are our own pages; without it nothing is granted. The gate checks the webContents, this checks the page.
// `names` is the one exception to "capture only in the bar and the test window": the main window's check for audio media answers yes, because
// Chromium gives a page the names of the microphones only when that check says yes. It is a check, never a request: no request is granted
// to the main window, so it still cannot open the microphone, the camera or the screen (T30).
export function installPermissionPolicy(
  ses: Session,
  gate: CaptureGate = NO_CAPTURE,
  pages?: SenderPolicy,
  names: CaptureGate = NO_CAPTURE,
): void {
  const grant = (wc: { id: number } | null, permission: string, details: Details): boolean =>
    (permission === 'display-capture' || (permission === 'media' && audioOnly(details))) &&
    details?.isMainFrame === true &&
    isTrustedPage(details.requestingUrl, details.securityOrigin, pages) &&
    gate.allowed(wc?.id ?? null);
  ses.setPermissionRequestHandler((wc, permission, callback, details) => callback(grant(wc, permission, details)));
  const deviceNames = (wc: { id: number } | null, permission: string, details: Details): boolean =>
    permission === 'media' &&
    details?.mediaType === 'audio' &&
    details.isMainFrame === true &&
    isTrustedPage(details.requestingUrl, details.securityOrigin, pages) &&
    names.allowed(wc?.id ?? null);
  ses.setPermissionCheckHandler(
    (wc, permission, _origin, details) => grant(wc, permission, details) || deviceNames(wc, permission, details),
  );
  ses.setDevicePermissionHandler(() => false);
}
