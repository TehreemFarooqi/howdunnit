import { pcAudioMode, systemVersionOf, type PcAudioMode } from '../../shared/pc-audio';
import { isTrustedFrame, type SenderPolicy } from '../trusted-frame';
import {
  desktopCapturer,
  webContents,
  type DesktopCapturerSource,
  type Session,
  type Streams,
  type WebFrameMain,
} from 'electron';

// getDisplayMedia in the overlay and in the hidden audio test window. Electron needs a video source to hand out loopback audio, so this returns the screen
// (or on macOS and Linux, the requesting frame itself, so the app never asks for the screen; the page stops and removes the video track at once; no thumbnail is ever taken here) plus
// `audio: 'loopback'`, and only for the top-level frame of the overlay (while a meeting listens) or of the audio test window (while it exists), while the gate is open. The gate is checked again
// after any await, so a meeting stopped in between gets no stream. Every other request is refused with `null`.
// `audioMode` chooses loopback or a refusal (`null`, so the page reports pc-unavailable). Omitted means loopback. The host wiring uses `pcAudioMode`: Windows and Linux are loopback, and Darwin is loopback only for arm64 on macOS 14.2 or later.

export interface DisplayMediaDeps {
  allowed(webContentsId: number | null): boolean;
  /** The id of the webContents that owns a frame. */
  ownerOf(frame: { parent: unknown | null } | null | undefined): number | null;
  /** Whether the frame is the top-level frame of one of our own pages (by URL). */
  trusted(frame: { parent: unknown | null; url?: string } | null | undefined): boolean;
  screen(): Promise<unknown | undefined>;
  /** `loopback` asks for system audio. Missing means loopback, so existing callers stay on the Windows path. */
  audioMode?(): PcAudioMode;
  /** Which video source to hand Electron alongside loopback audio. Absent means `'screen'`. Only Windows uses `'screen'`: on macOS asking for it needs the Screen Recording permission, and on Wayland it opens a screen picker. */
  videoSource?(): 'screen' | 'frame';
}

export function installDisplayMediaHandler(
  ses: Pick<Session, 'setDisplayMediaRequestHandler'>,
  deps: DisplayMediaDeps,
): void {
  ses.setDisplayMediaRequestHandler(
    (request, callback) => {
      // One answer, whatever happens: Electron throws if a bad answer is given and throws again if the callback is called twice.
      let answered = false;
      const answer = (streams: Streams | null): void => {
        if (answered) return;
        answered = true;
        try {
          callback(streams as Streams);
        } catch {
          // the request has already failed; nothing more to do
        }
      };
      void (async () => {
        try {
          const frame = request.frame;
          if (!frame || frame.parent !== null || !deps.trusted(frame) || !deps.allowed(deps.ownerOf(frame)))
            return answer(null);
          let mode: PcAudioMode;
          try {
            mode = deps.audioMode ? deps.audioMode() : 'loopback';
          } catch {
            return answer(null);
          }
          if (mode !== 'loopback') return answer(null);
          if (deps.videoSource?.() === 'frame') {
            return answer({ video: frame, audio: 'loopback' });
          }
          const video = await deps.screen();
          if (!video || !deps.allowed(deps.ownerOf(frame))) return answer(null);
          answer({ video: video as DesktopCapturerSource, audio: 'loopback' });
        } catch {
          answer(null);
        }
      })();
    },
    { useSystemPicker: false },
  );
}

export function electronDisplayMedia(allowed: (id: number | null) => boolean, pages: SenderPolicy): DisplayMediaDeps {
  return {
    allowed,
    trusted: (frame) =>
      !!frame && typeof frame.url === 'string' && isTrustedFrame({ url: frame.url, parent: frame.parent }, pages),
    ownerOf: (frame) => (frame ? (webContents.fromFrame(frame as WebFrameMain)?.id ?? null) : null),
    screen: async () =>
      (await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }))[0],
    // macOS version, not the Darwin kernel. Empty when this process is not Electron: Darwin then fails closed.
    audioMode: () => pcAudioMode(process.platform, systemVersionOf(process), process.arch),
    videoSource: () => (process.platform === 'win32' ? 'screen' : 'frame'),
  };
}
