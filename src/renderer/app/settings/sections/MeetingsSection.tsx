import React from 'react';
import type { Settings } from '../../../../shared/types';
import type { SettingsProps } from '../../useSettings';
import { AudioCheck, useAudioCheck } from '../../audio-test/AudioCheck';
import { SettingSwitch, SettingsGroup } from '../controls';
import { AUTO_ANSWER_SWITCH, MICROPHONE_SWITCH, SCREEN_SHARE_SWITCH } from '../meeting-switch-words';

export function toggleMicrophone(settings: Settings, update: SettingsProps['update']): void {
  void update({ meeting: { microphone: !settings.meeting.microphone } });
}

export function toggleAutoAnswer(settings: Settings, update: SettingsProps['update']): void {
  void update({ meeting: { autoAnswer: !settings.meeting.autoAnswer } });
}

export function toggleHideFromScreenShare(settings: Settings, update: SettingsProps['update']): void {
  void update({ meeting: { hideFromScreenShare: !settings.meeting.hideFromScreenShare } });
}

export function MeetingsSection({ settings, update }: SettingsProps): React.JSX.Element {
  // The same block as on the before-you-start screen: one component in two places. It ends its test when this page goes away.
  const audio = useAudioCheck();
  return (
    <MeetingsView
      settings={settings}
      update={update}
      audioCheck={
        <AudioCheck audio={audio} settings={settings} update={update} microphone={settings.meeting.microphone} />
      }
    />
  );
}

/** The Meetings page. It is not shown during a meeting (`settingsSectionsFor`): its switches are the starting values of the next one. */
export function MeetingsView({
  settings,
  update,
  audioCheck,
}: SettingsProps & { audioCheck?: React.ReactNode }): React.JSX.Element {
  return (
    <section data-testid="settings-meetings">
      <h2 className="title app-settings__heading">Meetings</h2>
      <SettingsGroup title="Listening">
        <SettingSwitch
          label={MICROPHONE_SWITCH.label}
          testId="microphone"
          checked={settings.meeting.microphone}
          onChange={() => toggleMicrophone(settings, update)}
          tip={MICROPHONE_SWITCH.tip}
        />
        <SettingSwitch
          label={AUTO_ANSWER_SWITCH.label}
          testId="auto-answer"
          checked={settings.meeting.autoAnswer}
          onChange={() => toggleAutoAnswer(settings, update)}
          tip={AUTO_ANSWER_SWITCH.tip}
        />
        <SettingSwitch
          label={SCREEN_SHARE_SWITCH.label}
          testId="hide-from-share"
          checked={settings.meeting.hideFromScreenShare}
          onChange={() => toggleHideFromScreenShare(settings, update)}
          tip={SCREEN_SHARE_SWITCH.tip}
        />
      </SettingsGroup>
      <SettingsGroup>{audioCheck}</SettingsGroup>
    </section>
  );
}
