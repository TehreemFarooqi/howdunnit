import React, { useState } from 'react';
import type { SettingsProps } from '../../useSettings';
import { SttSection } from '../../fields/SttSection';
import { SettingsGroup } from '../controls';
import { useSttName } from '../../fields/use-stt-name';
import { Mark } from '../../../common/design/Icon';
import type { KeyBanner } from '../../view-state';

/**
 * The banner at the top of the section when Start meeting was pressed with no transcription key: what to do and for which project, then,
 * after a good test, that the key is added and the way back to that meeting. The project's name is shown as text, never as markup.
 */
export function KeyBannerView({
  banner,
  sttName,
  saved = false,
  onBack,
}: {
  banner: KeyBanner;
  sttName: string;
  /** A key is stored and not yet tested. */
  saved?: boolean;
  onBack: () => void;
}): React.JSX.Element {
  return (
    <div className="app-key-banner hd-card" data-testid="key-banner">
      {banner.added ? (
        <>
          <p className="body app-key-banner__text" role="status">
            <Mark kind="tick" size={14} />
            <span>{`${sttName} key added.`}</span>
          </p>
          <button type="button" className="hd-btn hd-btn--primary" data-testid="key-banner-back" onClick={onBack}>
            Back to the meeting
          </button>
        </>
      ) : (
        <div className="app-key-banner__text">
          <p className="body app-key-banner__line">
            {saved
              ? `The ${sttName} key is saved. Press Test connection to go on to this meeting.`
              : `Add a ${sttName} key to start this meeting.`}
          </p>
          <p className="body-s hd-muted app-key-banner__line" data-testid="key-banner-project">
            {`for ${banner.project}`}
          </p>
        </div>
      )}
    </div>
  );
}

export function TranscriptionSection({
  settings,
  update,
  sttFocus,
  onSttFocused,
  banner = null,
  onKeyTested,
  onBackToMeeting,
}: SettingsProps & {
  /** Set when the person came here from Start meeting with no key. */
  banner?: KeyBanner | null;
  /** A good test of the key; the banner then turns into "Deepgram key added." */
  onKeyTested?: () => void;
  onBackToMeeting?: () => void;
  /** The pending request to point at the key field (0 when none); the field focuses it once. */
  sttFocus?: number;
  onSttFocused?: (focus: number) => void;
}): React.JSX.Element {
  const sttName = useSttName(settings.stt.provider);
  const [keyStored, setKeyStored] = useState(false);
  return (
    <section data-testid="settings-transcription">
      <h2 className="title app-settings__heading">Transcription</h2>
      {banner && (
        <KeyBannerView banner={banner} sttName={sttName} saved={keyStored} onBack={() => onBackToMeeting?.()} />
      )}
      <p className="app-settings__lead body-s hd-muted">
        Turns what is said in a meeting into text. Needed only for meetings.
      </p>
      <SettingsGroup title="Connection">
        <SttSection
          settings={settings}
          update={update}
          focus={sttFocus}
          onFocused={onSttFocused}
          onKeyStored={setKeyStored}
          onVerify={(r) => {
            if (r?.ok) onKeyTested?.();
          }}
        />
      </SettingsGroup>
    </section>
  );
}
