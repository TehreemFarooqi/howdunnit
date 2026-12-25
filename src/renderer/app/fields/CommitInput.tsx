import React, { useEffect, useId, useState } from 'react';
import { Mark } from '../../common/design/Icon';

/**
 * A text input that commits its value on blur or Enter, not on every keystroke.
 * Settings are validated strictly in main, and a changed OpenAI-compatible base
 * URL deletes the stored key, so a half-typed value must never be sent. A value `check` refuses is not committed: the text stays in the
 * field with the reason under it.
 */
export function CommitInput({
  value,
  onCommit,
  check,
  onRefused,
  ...rest
}: {
  value: string;
  onCommit: (value: string) => void;
  /** Why this value cannot be saved, or null. */
  check?: (value: string) => string | null;
  /** Told at each commit whether the field now holds a value that was refused, and so is not the one in use. */
  onRefused?: (refused: boolean) => void;
} & Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  'value' | 'onChange' | 'onBlur' | 'onKeyDown'
>): React.JSX.Element {
  const [draft, setDraft] = useState(value);
  const [problem, setProblem] = useState<string | null>(null);
  const problemId = useId();
  // Follow changes made elsewhere (other windows, a rejected patch reverting).
  useEffect(() => {
    setDraft(value);
    setProblem(null);
  }, [value]);
  const commit = (): void => {
    const refused = draft === value ? null : (check?.(draft) ?? null);
    setProblem(refused);
    onRefused?.(refused !== null);
    if (refused === null && draft !== value) onCommit(draft);
  };
  return (
    <>
      <input
        {...rest}
        value={draft}
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? problemId : undefined}
        onChange={(e) => {
          setDraft(e.target.value);
          setProblem(null);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
        }}
      />
      {problem && (
        <p id={problemId} className="hd-error body-s key-error" role="alert">
          <Mark kind="cross" size={14} /> {problem}
        </p>
      )}
    </>
  );
}
