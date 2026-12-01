import React, { useId } from 'react';
import { InfoTip } from '../../common/InfoTip';
import { Switch } from '../../common/Switch';

/** One group of a settings section: an optional small title, then its rows, ruled off from the group before it. `tip` adds an info icon with a short note beside the title. */
export function SettingsGroup({
  title,
  tip,
  children,
  testId,
}: {
  title?: string;
  tip?: string;
  children: React.ReactNode;
  testId?: string;
}): React.JSX.Element {
  const id = useId();
  return (
    <div
      className="app-group"
      role={title ? 'group' : undefined}
      aria-labelledby={title ? id : undefined}
      data-testid={testId}
    >
      {title && (
        <div className="app-group__head">
          <h3 id={id} className="app-group__title">
            {title}
          </h3>
          {tip && <InfoTip label={title} text={tip} />}
        </div>
      )}
      {children}
    </div>
  );
}

/** A switch with its visible label and, when given, help text, tied together for assistive technology. */
export function SettingSwitch({
  checked,
  onChange,
  label,
  help,
  tip,
  disabledReason,
  disabled,
  testId,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  help?: React.ReactNode;
  /** A longer explanation, shown in a tooltip on an info icon beside the label. */
  tip?: string;
  /** Why the switch cannot be used now; shown, and tied to the switch, only while `disabled`. */
  disabledReason?: string;
  disabled?: boolean;
  testId?: string;
}): React.JSX.Element {
  const labelId = useId();
  const helpId = useId();
  const reasonId = useId();
  const reason = disabled && disabledReason ? disabledReason : null;
  return (
    <div className="app-setting">
      <div className="app-setting__row">
        <span className="app-setting__name">
          <span id={labelId} className="app-setting__label">
            {label}
          </span>
          {tip && <InfoTip label={label} text={tip} />}
        </span>
        <Switch
          checked={checked}
          onChange={onChange}
          label={label}
          labelledBy={labelId}
          describedBy={[help ? helpId : null, reason ? reasonId : null].filter(Boolean).join(' ') || undefined}
          disabled={disabled}
          testId={testId}
        />
      </div>
      {help && (
        <p id={helpId} className="app-setting__help body-s hd-muted">
          {help}
        </p>
      )}
      {reason && (
        <p id={reasonId} className="app-setting__help body-s hd-muted">
          {reason}
        </p>
      )}
    </div>
  );
}
