import React from 'react';

/**
 * A switch: a button with role switch. The name comes from `labelledBy` (the id of visible text) or, failing that, `label`.
 * A switch that cannot be used is `aria-disabled` and ignores the press (Space and Enter on a button are presses).
 */
export function Switch({
  checked,
  onChange,
  label,
  labelledBy,
  describedBy,
  disabled,
  testId,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  labelledBy?: string;
  describedBy?: string;
  disabled?: boolean;
  testId?: string;
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={labelledBy ? undefined : label}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      className="hd-switch"
      // Not the native `disabled`: that takes the switch out of the tab order and hides its help text from a screen reader.
      aria-disabled={disabled ? true : undefined}
      data-testid={testId}
      onClick={() => {
        if (!disabled) onChange(!checked);
      }}
    />
  );
}
