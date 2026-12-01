import React from 'react';
import type { DeepPartial, Settings, SettingsSectionId } from '../../../shared/types';
import type { KeyBanner } from '../view-state';
import { settingsSectionsFor } from './sections';
import { AboutSection } from './sections/AboutSection';
import { AnswersSection } from './sections/AnswersSection';
import { AppearanceSection } from './sections/AppearanceSection';
import { MeetingBarSection } from './sections/MeetingBarSection';
import { MeetingsSection } from './sections/MeetingsSection';
import { ShortcutsSection } from './sections/ShortcutsSection';
import { TranscriptionSection } from './sections/TranscriptionSection';

/** The Settings view: its sections down the left, the open one on the right. The open section lives in the shell's view state. */
export function SettingsView({
  settings,
  update,
  saveError,
  section,
  onSection,
  sttFocus,
  onSttFocused,
  keyBanner = null,
  onKeyTested,
  onBackToMeeting,
  inMeeting = false,
}: {
  settings: Settings;
  update: (patch: DeepPartial<Settings>) => Promise<void>;
  saveError: string | null;
  section: SettingsSectionId;
  onSection: (s: SettingsSectionId) => void;
  /** The pending request to focus the transcription key (0 when none). */
  sttFocus: number;
  onSttFocused: (focus: number) => void;
  /** The banner for a meeting that waits for a transcription key, or null. */
  keyBanner?: KeyBanner | null;
  onKeyTested?: () => void;
  onBackToMeeting?: () => void;
  /** A meeting is starting or listening: only what takes effect in it is shown. */
  inMeeting?: boolean;
}): React.JSX.Element {
  const props = { settings, update };
  const shown = inMeeting ? 'meeting-bar' : section;
  return (
    <div className="app-settings" data-testid="settings-view">
      <h1 className="hd-visually-hidden" tabIndex={-1} data-view-heading>
        Settings
      </h1>
      <nav className="app-settings__nav" aria-label="Settings sections">
        {settingsSectionsFor(inMeeting).map((s) => (
          <button
            key={s.id}
            type="button"
            className="app-settings__navbtn"
            data-testid={`settings-nav-${s.id}`}
            aria-current={s.id === shown ? 'page' : undefined}
            onClick={() => onSection(s.id)}
          >
            {s.label}
          </button>
        ))}
      </nav>
      <div className="app-settings__content">
        {saveError && (
          <div role="alert" className="hd-error body-s app-settings__error">
            {saveError}
          </div>
        )}
        {shown === 'answers' && <AnswersSection {...props} />}
        {shown === 'transcription' && (
          <TranscriptionSection
            {...props}
            sttFocus={sttFocus}
            onSttFocused={onSttFocused}
            banner={keyBanner}
            onKeyTested={onKeyTested}
            onBackToMeeting={onBackToMeeting}
          />
        )}
        {shown === 'meetings' && <MeetingsSection {...props} />}
        {shown === 'meeting-bar' && <MeetingBarSection {...props} inMeeting={inMeeting} />}
        {shown === 'appearance' && <AppearanceSection {...props} />}
        {shown === 'shortcuts' && <ShortcutsSection settings={settings} />}
        {shown === 'about' && <AboutSection />}
      </div>
    </div>
  );
}
