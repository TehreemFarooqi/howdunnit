import React, { useEffect, useState } from 'react';

/**
 * A text input that commits its value on blur or Enter, not on every keystroke.
 * Settings are validated strictly in main, and a changed OpenAI-compatible base
 * URL deletes the stored key, so a half-typed value must never be sent.
 */
export function CommitInput({
  value,
  onCommit,
  ...rest
}: {
  value: string;
  onCommit: (value: string) => void;
} & Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  'value' | 'onChange' | 'onBlur' | 'onKeyDown'
>): React.JSX.Element {
  const [draft, setDraft] = useState(value);
  // Follow changes made elsewhere (other windows, a rejected patch reverting).
  useEffect(() => setDraft(value), [value]);
  const commit = (): void => {
    if (draft !== value) onCommit(draft);
  };
  return (
    <input
      {...rest}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
      }}
    />
  );
}
