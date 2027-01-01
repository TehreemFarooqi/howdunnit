import React, { useEffect, useState } from 'react';
import type { AppInfo, UpdateStatus } from '../../../../shared/types';
import { updateSentence, useUpdateStatus } from '../../home/UpdateBanner';
import { PrivacyLink } from '../../../common/PrivacyLink';

/** The one line about updates, in the build that updates itself. */
export function AboutUpdateLine({ status }: { status: UpdateStatus | null }): React.JSX.Element | null {
  const sentence = updateSentence(status);
  if (sentence === null) return null;
  return (
    <p className="body-s hd-muted" role="status" data-testid="about-update">
      {sentence}
    </p>
  );
}

export function AboutSection(): React.JSX.Element {
  const [info, setInfo] = useState<AppInfo | null>(null);
  useEffect(() => {
    void window.howdunnit.appInfo().then(setInfo, () => undefined);
  }, []);
  const update = useUpdateStatus();
  return (
    <section data-testid="settings-about">
      <h2 className="title app-settings__heading">{`Howdunnit${info ? ` v${info.version}` : ''}`}</h2>
      <AboutUpdateLine status={update} />
      <p className="body">You dunnit. Now for the how.</p>
      <p className="app-setting__help body-s hd-muted">
        Open source under the MIT licence. Other licences are in the third-party notices.
      </p>
      <PrivacyLink />
    </section>
  );
}
