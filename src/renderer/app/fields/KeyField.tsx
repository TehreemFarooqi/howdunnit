import React, { useId, useState } from 'react';
import { computerWord } from '../../../shared/platform';
import type { VerifyResult } from '../../../shared/types';
import { Mark } from '../../common/design/Icon';
import { rendererPlatform } from '../../common/host-platform';
import { cleanIpcError } from '../../common/format';
import { SuccessNote, useFlash } from '../../common/Success';

/** How long "Key saved" stays under the field. */
export const KEY_SAVED_MS = 4000;

/** What Test connection says while a typed key is not saved: a test reads the stored key, so it would answer for another one. */
export function unsavedKeyResult(hasKey: boolean): VerifyResult {
  return { ok: false, message: `Press ${hasKey ? 'Replace' : 'Save'} to save the key, then test the connection.` };
}

/** The Save button's look: the filled (primary) button only while the field has text, so a screen never shows two primary buttons at once. */
export function keySaveClass(hasText: boolean): string {
  return `hd-btn ${hasText ? 'hd-btn--primary' : 'hd-btn--secondary'} hd-btn--sm`;
}

/** Saves a key. A rejected save becomes a cleaned sentence, so the field can say why nothing was saved. */
export async function saveKeyCall(
  run: () => Promise<Record<string, boolean>>,
): Promise<{ status: Record<string, boolean> } | { error: string }> {
  try {
    return { status: await run() };
  } catch (err) {
    return { error: cleanIpcError(err) };
  }
}

/** The line under the key field when a save was refused: error style, the cross, announced. Nothing when there is no message. */
export function KeySaveError({ message }: { message: string | null }): React.JSX.Element | null {
  if (!message) return null;
  return (
    <p className="hd-error body-s key-error" role="alert" data-testid="key-save-error">
      <Mark kind="cross" size={14} /> {message}
    </p>
  );
}

/** An API key box. The key goes to main and is never shown again; only whether one is set. */
export function KeyField({
  providerId,
  hasKey,
  onSaved,
  inputRef,
  onTypingChange,
}: {
  providerId: string;
  hasKey: boolean;
  onSaved: (status: Record<string, boolean>) => void;
  inputRef?: React.Ref<HTMLInputElement>;
  /** Told whether the box holds typed text, so a section can say what replacing the key changes. */
  onTypingChange?: (typing: boolean) => void;
}): React.JSX.Element {
  const [value, setValueState] = useState('');
  // Spaces around a pasted key are not part of it, and spaces alone are not a key.
  const key = value.trim();
  const setValue = (v: string): void => {
    setValueState(v);
    onTypingChange?.(v.trim() !== '');
  };
  const [error, setError] = useState<string | null>(null);
  const saved = useFlash(KEY_SAVED_MS);
  const save = async (): Promise<void> => {
    const r = await saveKeyCall(() => window.howdunnit.secretsSet(providerId, key));
    if ('error' in r) {
      setError(r.error);
      return;
    }
    setError(null);
    onSaved(r.status);
    setValue('');
    saved.show('Key saved');
  };
  const inputId = useId();
  return (
    <div className="field">
      <label className="hd-label" htmlFor={inputId}>
        <span>API key</span>
        {hasKey && (
          <span className="key-status body-s hd-muted">
            <Mark kind="tick" size={12} /> Key added
          </span>
        )}
      </label>
      <div className="row">
        <input
          id={inputId}
          ref={inputRef}
          className="hd-field"
          data-testid={`key-input-${providerId}`}
          type="password"
          placeholder={hasKey ? `Stored encrypted on this ${computerWord(rendererPlatform())}` : 'Paste API key'}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
            saved.clear();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && key) void save();
          }}
        />
        <button
          className={keySaveClass(key !== '')}
          data-testid={`key-save-${providerId}`}
          disabled={!key}
          onClick={() => void save()}
        >
          {hasKey ? 'Replace' : 'Save'}
        </button>
      </div>
      <KeySaveError message={error} />
      <div className="key-saved">
        <SuccessNote text={saved.text} testId="key-saved" />
      </div>
    </div>
  );
}
