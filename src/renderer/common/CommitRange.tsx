import React, { useEffect, useId, useRef, useState } from 'react';

/**
 * Calls `onCommit` and returns true when the released value differs from the value shown, or when the stored value
 * differs from it (a stored value outside the control's range, which the control shows clamped). Never on a movement that
 * changed nothing and was stored as shown.
 */
export function commitIfChanged(draft: number, shown: number, stored: number, onCommit: (v: number) => void): boolean {
  if (draft === shown && draft === stored) return false;
  onCommit(draft);
  return true;
}

/** The markup is the same in both windows; the class names differ because each window loads only its own stylesheet. */
const LOOKS = {
  app: { root: 'app-range', row: 'app-range__row', input: undefined, value: 'app-range__value body-s' },
  bar: { root: 'bar-range', row: 'bar-range__row', input: 'bar-range__input', value: 'bar-range__value' },
} as const;

export interface CommitRangeProps {
  value: number;
  /** The raw stored value when it differs from `value` (shown clamped); any release then writes the shown value. */
  stored?: number;
  min: number;
  max: number;
  step: number;
  onCommit: (v: number) => void;
  label: string;
  testId: string;
  format: (v: number) => string;
  /** Whose stylesheet draws it. */
  look?: 'app' | 'bar';
}

/**
 * A native range input. It holds a draft while it moves and commits when the pointer is released, a key is released
 * or focus leaves, never once per pixel of movement, so one drag is one write. The value is also shown as text beside it.
 */
export function CommitRange({
  value,
  stored = value,
  min,
  max,
  step,
  onCommit,
  label,
  testId,
  format,
  look = 'app',
}: CommitRangeProps): React.JSX.Element {
  const c = LOOKS[look];
  const id = useId();
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  // Set by a pointer press, a key other than Tab or a change; a release without one (focus passing through) writes nothing.
  const touched = useRef(false);
  const release = (): void => {
    if (!touched.current) return;
    touched.current = false;
    commitIfChanged(draft, value, stored, onCommit);
  };
  const fill = max > min ? Math.round(((draft - min) / (max - min)) * 100) : 0;
  return (
    <div className={c.root}>
      <label className="hd-label" htmlFor={id}>
        {label}
      </label>
      <div className={c.row}>
        <input
          id={id}
          type="range"
          className={c.input}
          data-testid={testId}
          min={min}
          max={max}
          step={step}
          value={draft}
          aria-valuetext={format(draft)}
          style={{ '--fill': `${fill}%` } as React.CSSProperties}
          onChange={(e) => {
            touched.current = true;
            setDraft(Number(e.target.value));
          }}
          onPointerDown={() => {
            touched.current = true;
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Tab') touched.current = true;
          }}
          onPointerUp={release}
          onKeyUp={release}
          onBlur={release}
        />
        <span className={c.value} aria-hidden="true">
          {format(draft)}
        </span>
      </div>
    </div>
  );
}
