import React, { useEffect, useState } from 'react';
import type { UpdateBlock, UpdateStatus } from '../../../shared/types';
import { accountAvailable } from '../../../shared/flavour';
import { useInMeeting } from '../settings/useInMeeting';

/** Why Restart is off, beside the greyed button. */
const BLOCKED: Record<UpdateBlock, string> = {
  meeting: 'Restart is off while a meeting runs.',
  preparing: 'Restart is off while a project is being prepared.',
};
const REASON_ID = 'update-blocked';

/** What Settings, About says about updates, or null for nothing to say. */
export function updateSentence(status: UpdateStatus | null): string | null {
  if (status === null || status.state === 'unavailable') return null;
  if (status.state === 'outside-applications') return 'Howdunnit must be in the Applications folder to update itself.';
  if (status.state === 'ready') {
    const version = status.version === null ? 'An update' : `Version ${status.version}`;
    return `${version} is ready. It is installed when Howdunnit quits.`;
  }
  if (status.state === 'failed') return 'Checking for updates did not work. Howdunnit tries again later.';
  if (status.lastCheckAt === null) return null;
  return `Last checked for updates: ${new Date(status.lastCheckAt).toLocaleString()}.`;
}

/** Reads the update state now and on each change main reports. Returns the cleanup. */
export function watchUpdates(
  api: Pick<Window['howdunnit'], 'updateStatus' | 'onUpdateChanged'>,
  set: (status: UpdateStatus) => void,
): () => void {
  let alive = true;
  const read = (): void => {
    void api.updateStatus().then(
      (s) => alive && set(s),
      () => undefined,
    );
  };
  const off = api.onUpdateChanged(read);
  read();
  return () => {
    alive = false;
    off();
  };
}

/** The update state, or null until it is read. The free build has no update channels and asks for nothing. */
export function useUpdateStatus(): UpdateStatus | null {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  useEffect(() => (accountAvailable() ? watchUpdates(window.howdunnit, setStatus) : undefined), []);
  return status;
}

/** A press on Restart. Returns why it did not restart, or null. A greyed button asks main for nothing. */
export async function pressRestart(
  api: Pick<Window['howdunnit'], 'updateRestart'>,
  blocked: UpdateBlock | null,
): Promise<UpdateBlock | null> {
  if (blocked !== null) return null;
  const result = await api.updateRestart();
  return result.ok || result.reason === 'not-ready' ? null : result.reason;
}

export function UpdateBannerView({
  status,
  blocked,
  refused = null,
  onRestart,
}: {
  status: UpdateStatus | null;
  blocked: UpdateBlock | null;
  /** What main answered the last press with; said, and the button stays usable. */
  refused?: UpdateBlock | null;
  onRestart: () => void;
}): React.JSX.Element | null {
  if (status?.state !== 'ready') return null;
  const reason = blocked ?? refused;
  return (
    <div className="home__key" data-testid="update-banner">
      <p className="body-s hd-muted home__key-text" role="status">
        <span>An update is ready.</span>
      </p>
      <div className="home__key-actions">
        {reason !== null && (
          <span className="body-s hd-muted" id={REASON_ID} role="status">
            {BLOCKED[reason]}
          </span>
        )}
        {/* aria-disabled, not disabled: the button keeps keyboard focus and its reason is read with it. */}
        <button
          type="button"
          className="hd-btn hd-btn--secondary hd-btn--sm"
          aria-disabled={blocked !== null ? true : undefined}
          aria-describedby={reason !== null ? REASON_ID : undefined}
          onClick={onRestart}
        >
          Restart
        </button>
      </div>
    </div>
  );
}

/** Home's banner for a downloaded update. `preparing`: a project is being read or prepared. */
export function UpdateBanner({ preparing }: { preparing: boolean }): React.JSX.Element | null {
  const status = useUpdateStatus();
  const inMeeting = useInMeeting(status?.state === 'ready');
  const [refused, setRefused] = useState<UpdateBlock | null>(null);
  const blocked: UpdateBlock | null = inMeeting ? 'meeting' : preparing ? 'preparing' : null;
  // What main said of an earlier press no longer holds once what this window sees changes.
  useEffect(() => setRefused(null), [blocked]);
  // Main also counts an open meeting bar as a meeting, and nothing tells this window that the bar closed: coming back to
  // the window drops what main said, and the next press asks again.
  useEffect(() => {
    const clear = (): void => setRefused(null);
    window.addEventListener('focus', clear);
    return () => window.removeEventListener('focus', clear);
  }, []);
  return (
    <UpdateBannerView
      status={status}
      blocked={blocked}
      refused={refused}
      onRestart={() => void pressRestart(window.howdunnit, blocked).then(setRefused, () => undefined)}
    />
  );
}
