import React from 'react';
import { CommitRange } from '../../../common/CommitRange';
import type { SettingsProps } from '../../useSettings';
import { SettingSwitch, SettingsGroup } from '../controls';
import { AUTO_ANSWER_SWITCH } from '../meeting-switch-words';
import { toggleAutoAnswer } from './MeetingsSection';
import {
  FONT_SIZE_RANGE,
  OPACITY_RANGE,
  clampFontSize,
  opacityShown,
  fontSizePatch,
  opacityPatch,
} from '../../../common/meeting-bar';

/**
 * Both ranges commit on release (pointer, key or blur), so one drag is one write. During a meeting this is the only section shown, and it
 * also holds the automatic-answer switch, which takes effect in that meeting at once.
 */
export function MeetingBarSection({
  settings,
  update,
  inMeeting = false,
}: SettingsProps & { inMeeting?: boolean }): React.JSX.Element {
  return (
    <section data-testid="settings-meeting-bar">
      <h2 className="title app-settings__heading">Meeting bar</h2>
      <SettingsGroup title="Look" tip="These can also be changed during a meeting, from the meeting bar.">
        <CommitRange
          {...OPACITY_RANGE}
          value={opacityShown(settings.overlay.opacity)}
          stored={settings.overlay.opacity}
          onCommit={(v) => void update(opacityPatch(v))}
        />
        <CommitRange
          {...FONT_SIZE_RANGE}
          value={clampFontSize(settings.overlay.fontSize)}
          stored={settings.overlay.fontSize}
          onCommit={(v) => void update(fontSizePatch(v))}
        />
      </SettingsGroup>
      {inMeeting && (
        <SettingsGroup>
          <SettingSwitch
            label={AUTO_ANSWER_SWITCH.label}
            testId="auto-answer"
            checked={settings.meeting.autoAnswer}
            onChange={() => toggleAutoAnswer(settings, update)}
            tip={AUTO_ANSWER_SWITCH.tip}
          />
        </SettingsGroup>
      )}
    </section>
  );
}
