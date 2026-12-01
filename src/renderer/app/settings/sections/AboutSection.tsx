import React, { useEffect, useState } from 'react';
import type { AppInfo } from '../../../../shared/types';

export function AboutSection(): React.JSX.Element {
  const [info, setInfo] = useState<AppInfo | null>(null);
  useEffect(() => {
    void window.howdunnit.appInfo().then(setInfo, () => undefined);
  }, []);
  return (
    <section data-testid="settings-about">
      <h2 className="title app-settings__heading">{`Howdunnit${info ? ` v${info.version}` : ''}`}</h2>
      <p className="body">You dunnit. Now for the how.</p>
      <p className="app-setting__help body-s hd-muted">
        Howdunnit is open source under the MIT licence. The licences of the software and typefaces it includes are in
        its third-party notices.
      </p>
    </section>
  );
}
