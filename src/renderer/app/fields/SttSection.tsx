import React, { useEffect, useId, useRef, useState } from 'react';
import type { ProviderInfo, VerifyResult } from '../../../shared/types';
import { listensThroughAccount } from '../../../shared/account-listening';
import { requestGate } from '../../common/request-gate';
import type { SettingsProps } from '../useSettings';
import { KeyField, unsavedKeyResult } from './KeyField';
import { sttNeedsKeyField } from './stt-key-field';
import { verifyCall, VerifyResultView } from './LlmSection';

/** While answers use the account, meetings listen through it: no key, nothing to choose or test. */
function AccountListeningNote(): React.JSX.Element {
  return (
    <p className="body-s hd-muted" data-testid="stt-account-note">
      Meetings are transcribed through your Howdunnit account.
    </p>
  );
}
/**
 * The transcription fields. The Store build has none: meetings listen through the account, so there is nothing to choose, store or test,
 * and nothing is asked of main (no provider list, no key status).
 */
export function SttSection(props: SttSectionProps): React.JSX.Element {
  return listensThroughAccount() ? <AccountListeningNote /> : <KeyedSttSection {...props} />;
}

type SttSectionProps = SettingsProps & {
  /** Changes each time something asks for the key field (Start meeting without a key); 0 or absent means no request. */
  focus?: number;
  /** Called once the key field has been scrolled to and focused, so the request is not repeated. */
  onFocused?: (focus: number) => void;
  /** Called with each test result, and with null when a change makes the last result stale (first-run setup waits for a good one). */
  onVerify?: (r: VerifyResult | null) => void;
  /** Told whether the chosen provider has a stored key, once that is known and after each save. */
  onKeyStored?: (stored: boolean) => void;
};

/** The own-key transcription fields: provider, key and a Test button. */
function KeyedSttSection({
  settings,
  update,
  focus,
  onFocused,
  onVerify,
  onKeyStored,
}: SttSectionProps): React.JSX.Element {
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [keyStatus, setKeyStatus] = useState<Record<string, boolean>>({});
  const [verify, setVerifyState] = useState<VerifyResult | null>(null);
  const setVerify = (r: VerifyResult | null): void => {
    setVerifyState(r);
    onVerify?.(r);
  };
  const verifyGate = useRef(requestGate()).current;
  const keyRef = useRef<HTMLInputElement>(null);
  const [typingKey, setTypingKey] = useState(false);
  const providerId = useId();

  useEffect(() => {
    void window.howdunnit.providersList().then((p) => setProviders(p.stt));
    void window.howdunnit.secretsStatus().then(setKeyStatus);
  }, []);

  // A key saved after a test makes that result stale, as in the answers section.
  useEffect(() => {
    verifyGate.invalidate();
    setVerify(null);
  }, [keyStatus]);

  useEffect(() => {
    if (focus) {
      keyRef.current?.scrollIntoView?.({ block: 'center' });
      keyRef.current?.focus();
      onFocused?.(focus);
    }
  }, [focus]);

  const id = settings.stt.provider;
  useEffect(() => onKeyStored?.(!!keyStatus[id]), [keyStatus, id]);
  const testConnection = async (): Promise<void> => {
    const show = verifyGate.guard(setVerify);
    if (typingKey) return show(unsavedKeyResult(!!keyStatus[id]));
    show(await verifyCall(() => window.howdunnit.providerVerify('stt', id)));
  };
  return (
    <>
      <div className="field">
        <label className="hd-label" htmlFor={providerId}>
          Provider
        </label>
        <select
          id={providerId}
          className="hd-field"
          data-testid="stt-provider"
          value={id}
          onChange={(e) => {
            verifyGate.invalidate();
            setVerify(null);
            setTypingKey(false); // the key box is made again for the new provider
            void update({ stt: { provider: e.target.value } });
          }}
        >
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.displayName}
            </option>
          ))}
        </select>
      </div>
      {sttNeedsKeyField(id) && (
        <KeyField
          key={id}
          providerId={id}
          hasKey={!!keyStatus[id]}
          onSaved={setKeyStatus}
          inputRef={keyRef}
          onTypingChange={setTypingKey}
        />
      )}
      <div className="field">
        <button
          className="hd-btn hd-btn--secondary hd-btn--sm"
          data-testid="stt-test"
          onClick={() => void testConnection()}
        >
          Test connection
        </button>
        <VerifyResultView result={verify} />
      </div>
    </>
  );
}
