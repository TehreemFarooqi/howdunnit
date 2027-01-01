import React from 'react';
import { screenShareHiding } from '../../../shared/platform';
import { rendererPlatform } from '../../common/host-platform';
import { SettingSwitch } from './controls';
import { SCREEN_SHARE_PARTIAL, SCREEN_SHARE_SWITCH, SCREEN_SHARE_UNAVAILABLE } from './meeting-switch-words';

/** The hide-from-screen-share control, in the same state on the start screen and in Settings. */
export function ScreenShareSwitch({
  checked,
  onChange,
  disabled,
  testId,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  testId: string;
}): React.JSX.Element {
  const hiding = screenShareHiding(rendererPlatform());
  if (hiding === 'unavailable') {
    return (
      <p className="body-s hd-muted" data-testid="screen-share-hiding" data-state="unavailable">
        {SCREEN_SHARE_UNAVAILABLE}
      </p>
    );
  }
  return (
    <div data-testid="screen-share-hiding" data-state={hiding}>
      <SettingSwitch
        label={SCREEN_SHARE_SWITCH.label}
        tip={SCREEN_SHARE_SWITCH.tip}
        checked={checked}
        onChange={onChange}
        disabled={disabled}
        testId={testId}
      />
      {hiding === 'partial' && (
        <p className="body-s hd-muted" data-testid="screen-share-partial">
          {SCREEN_SHARE_PARTIAL}
        </p>
      )}
    </div>
  );
}
