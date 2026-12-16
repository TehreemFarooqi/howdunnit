import React, { useEffect, useId, useRef, useState } from 'react';
import type { ProviderInfo, VerifyResult } from '../../../shared/types';
import { isAccountProviderId } from '../../../shared/providers';
import { requestGate } from '../../common/request-gate';
import type { SettingsProps } from '../useSettings';
import { KeyField } from './KeyField';
import { sttNeedsKeyField } from './stt-key-field';
import { useSttName } from './use-stt-name';
import { verifyCall, VerifyResultView } from './LlmSection';

/** Said while answers use the account: it does not cover meetings. A component of its own, so the name is read only when the note is drawn. */
function AccountNote({ sttProviderId }: { sttProviderId: string }): React.JSX.Element {
  const sttName = useSttName(sttProviderId);
  return (
    <p className="body-s hd-muted" data-testid="stt-account-note">
      Your Howdunnit account covers answers. Meetings still need a key of your own for {sttName}.
    </p>
  );
}

/** The transcription fields: provider, key and a Test button. */
export function SttSection({
  settings,
  update,
  focus,
  onFocused,
  onVerify,
}: SettingsProps & {
  /** Changes each time something asks for the key field (Start meeting without a key); 0 or absent means no request. */
  focus?: number;
  /** Called once the key field has been scrolled to and focused, so the request is not repeated. */
  onFocused?: (focus: number) => void;
  /** Called with each test result, and with null when a change makes the last result stale (first-run setup waits for a good one). */
  onVerify?: (r: VerifyResult | null) => void;
}): React.JSX.Element {
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [keyStatus, setKeyStatus] = useState<Record<string, boolean>>({});
  const [verify, setVerifyState] = useState<VerifyResult | null>(null);
  const setVerify = (r: VerifyResult | null): void => {
    setVerifyState(r);
    onVerify?.(r);
  };
  const verifyGate = useRef(requestGate()).current;
  const keyRef = useRef<HTMLInputElement>(null);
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
  const testConnection = async (): Promise<void> => {
    const show = verifyGate.guard(setVerify);
    show(await verifyCall(() => window.howdunnit.providerVerify('stt', id)));
  };
  return (
    <>
      {isAccountProviderId(settings.llm.provider) && <AccountNote sttProviderId={settings.stt.provider} />}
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
        <KeyField key={id} providerId={id} hasKey={!!keyStatus[id]} onSaved={setKeyStatus} inputRef={keyRef} />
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
