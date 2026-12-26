import React from 'react';
import { rangeText, TYPICAL_PREPARE_MINUTES } from '../../../shared/estimate';
import { ConnectError } from './ConnectError';

// The loop path is the one in design-system/components/FilmStrip/preview.html (viewBox 0 0 300 120).
const LOOP_PATH =
  'M34 70 C 26 26, 140 6, 232 16 C 296 24, 298 84, 238 102 C 168 122, 48 114, 20 82 C 6 62, 44 36, 96 30';

/** The brand's film strip: decorative, tilted, and running off the right edge of the window. Used by the empty home page and the first screen. */
export function Strip(): React.JSX.Element {
  return (
    <div className="home-empty__strip">
      <div className="hd-strip hd-strip--tilt" aria-hidden="true">
        <div className="hd-strip__edge">
          <span>HDN 400</span>
          <span>▸ 12</span>
          <span>▸ 13</span>
          <span>▸ 13A</span>
        </div>
        <div className="hd-strip__holes" />
        <div className="hd-strip__frames">
          <div className="hd-frame">
            <span className="hd-frame__meta">claude code, 21 oct</span>
            <span>&gt; why does the queue die</span>
            <span className="hd-frame__num">▸ 12</span>
          </div>
          <div className="hd-frame hd-frame--selected">
            <span className="hd-frame__meta">src/queue/retry.ts</span>
            <span>const BACKOFF_MS = 7000;</span>
            <span className="hd-stamp hd-frame__stamp">’26 11 13</span>
            <svg className="hd-loop hd-loop--draw" viewBox="0 0 300 120" preserveAspectRatio="none" aria-hidden="true">
              <path d={LOOP_PATH} />
            </svg>
            <span className="hd-frame__num">▸ 13</span>
          </div>
          <div className="hd-frame">
            <span>429 Too Many Requests</span>
            <span>retry-after: 6</span>
            <span className="hd-frame__num">▸ 13A</span>
          </div>
        </div>
        <div className="hd-strip__holes" />
      </div>
      <span className="hd-note home-empty__note" aria-hidden="true">
        found it.
      </span>
    </div>
  );
}

/** `inert`: the prepare sheet is open over this page. */
export function EmptyHome({
  onConnect,
  connecting,
  connectError = null,
  inert = false,
  notice = null,
  account = false,
}: {
  onConnect: () => void;
  connecting: boolean;
  connectError?: string | null;
  inert?: boolean;
  /** The account banner, when the account cannot be used: above the button that would start a project. */
  notice?: React.ReactNode;
  /** Answers use the Howdunnit account: the time estimate then names no model. */
  account?: boolean;
}): React.JSX.Element {
  return (
    <div className="home-empty" data-testid="home-empty" tabIndex={-1} inert={inert}>
      <div className="home-empty__text">
        <h1 className="display-l" tabIndex={-1} data-view-heading>
          You haven&apos;t dunnit yet.
        </h1>
        <p className="body hd-muted">
          Connect a project folder. Howdunnit reads the code and your Claude Code and Cursor history for it, and writes
          project notes and an index of the project, ready for your meetings.
        </p>
        {notice}
        {/* Picks the folder, then opens the prepare sheet: the person agrees there, not here. */}
        <button
          className="hd-btn hd-btn--primary"
          data-testid="connect-project"
          disabled={connecting}
          onClick={onConnect}
        >
          Connect a project
        </button>
        {/* Directly under the button that caused it, above the time line. */}
        {connectError && <ConnectError message={connectError} />}
        {/* An estimate from the builds measured so far, not a promise. */}
        <p className="hd-label">
          {`Takes about ${rangeText(TYPICAL_PREPARE_MINUTES.min, TYPICAL_PREPARE_MINUTES.max)} minutes for a project of ${rangeText(TYPICAL_PREPARE_MINUTES.filesMin, TYPICAL_PREPARE_MINUTES.filesMax)} files of code and configuration (an estimate from ${TYPICAL_PREPARE_MINUTES.n} builds${account ? '' : ' on Claude'}).`}
        </p>
      </div>
      <Strip />
    </div>
  );
}
