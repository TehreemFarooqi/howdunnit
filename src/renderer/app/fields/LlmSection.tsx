import React, { useEffect, useId, useState } from 'react';
import type { ModelInfo, ProviderInfo, VerifyResult } from '../../../shared/types';
import { endpointOf } from '../../../shared/provider-endpoints';
import { DEFAULT_PROVIDER, isAccountProviderId, specOf } from '../../../shared/providers';
import { Icon, Mark } from '../../common/design/Icon';
import { cleanIpcError } from '../../common/format';
import { requestGate } from '../../common/request-gate';
import { modelsRequest, resetModels } from './models-request';
import { Success } from '../../common/Success';
import type { SettingsProps } from '../useSettings';
import { SettingsGroup } from '../settings/controls';
import { AccountPanel } from '../settings/AccountPanel';
import { CommitInput } from './CommitInput';
import { KeyField } from './KeyField';
import { modelHint, ProviderNotice, providerNoticeShown, providerSelectHandler } from './provider-change';

/** Runs a connection test. A call that is rejected becomes a failed result with a readable sentence, so the screen always shows an outcome. */
export async function verifyCall(run: () => Promise<VerifyResult>): Promise<VerifyResult> {
  try {
    return await run();
  } catch (err) {
    return { ok: false, message: cleanIpcError(err) };
  }
}

/** The outcome of a connection test: "Connected" with the green tick, or the provider's message with a cross. */
export function VerifyResultView({ result }: { result: VerifyResult | null }): React.JSX.Element {
  return (
    <div role="status" aria-live="polite">
      {result && (
        <div className="verify-result" data-testid="verify-result" data-ok={result.ok ? 'true' : 'false'}>
          {result.ok ? (
            <Success text={`Connected${result.message ? ` - ${result.message}` : ''}`} />
          ) : (
            <span className="hd-error">
              <Mark kind="cross" size={14} /> {cleanIpcError(result.message)}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/** The fields of one group in Settings, or the plain fields where the section is not grouped (first-run setup). A module-level component, so the fields keep their place between draws. */
function Group({
  grouped,
  title,
  children,
}: {
  grouped?: boolean;
  title: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return grouped ? <SettingsGroup title={title}>{children}</SettingsGroup> : <>{children}</>;
}

/** The providers offered in the list: without the account when first-run setup is on own keys. */
export const listedProviders = (providers: readonly ProviderInfo[], hideAccount?: boolean): ProviderInfo[] =>
  providers.filter((p) => !hideAccount || !isAccountProviderId(p.id));

/** The line under the provider list while the one shown is not the one answers use: nothing changes until the switch is confirmed. */
export const providerInUseNote = (shownId: string, inUseId: string, inUseName: string | undefined): string | null =>
  shownId !== inUseId && inUseName ? `Answers still use ${inUseName}.` : null;

/** Whether the provider's own key and address fields are drawn: not while the account is the provider shown in the list, which needs neither. */
export const keyFieldsShown = (shownId: string): boolean => !isAccountProviderId(shownId);

/** The answer-provider fields: provider, key or endpoint, model and a Test button. Used by the Answers section in Settings and by first-run setup. */
export function LlmSection({
  settings,
  update,
  onVerify,
  grouped,
  providerNotice,
  hideAccount,
  hideModelHint,
}: SettingsProps & {
  /** Called with each test result, and with null when a change makes the last result stale. */
  onVerify?: (r: VerifyResult | null) => void;
  /** Settings: the fields sit in two groups, the provider and the model. First-run setup draws them plain. */
  grouped?: boolean;
  /** Settings: say in one line, when the provider, its address or its key is about to change, that prepared projects follow it. */
  providerNotice?: boolean;
  /** First-run setup with own keys: the account is not offered in the provider list and its panel is never drawn. */
  hideAccount?: boolean;
  /** First-run setup says it once, under Next, so the line under the field is left out. */
  hideModelHint?: boolean;
}): React.JSX.Element {
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [keyStatus, setKeyStatus] = useState<Record<string, boolean>>({});
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [modelsNote, setModelsNote] = useState<string | null>(null);
  const [verify, setVerifyState] = useState<VerifyResult | null>(null);
  // What the provider-change notice is decided from: a change of provider or address on this visit, and text typed over a stored key.
  const [destinationChanged, setDestinationChanged] = useState(false);
  const [typingKey, setTypingKey] = useState(false);
  // The account chosen in the list but not in use yet: answers switch to it only in the confirmation (main writes that setting), so nothing is saved here.
  const [accountChosen, setAccountChosen] = useState<string | null>(null);

  const providerId = useId();
  const addressId = useId();
  const modelId = useId();
  const llmId = settings.llm.provider;
  const shownId = accountChosen ?? llmId;
  const accountShown = !hideAccount && isAccountProviderId(shownId);
  const llmProvider = providers.find((p) => p.id === llmId);
  const spec = specOf(llmId);
  const inUseNote = providerInUseNote(shownId, llmId, llmProvider?.displayName);

  // A reply is shown only for the settings it was asked about: each change that makes earlier replies stale invalidates these.
  const [modelsGate] = useState(requestGate);
  const [verifyGate] = useState(requestGate);

  const setVerify = (r: VerifyResult | null): void => {
    setVerifyState(r);
    onVerify?.(r);
  };
  /** The provider, address, key or model changed: the last test result, and any test still on its way, no longer describe the settings. */
  const settingsChanged = (): void => {
    verifyGate.invalidate();
    setVerify(null);
  };

  /** A model-list request for the provider chosen now. Its guards are taken here, so running it later cannot show a list for settings changed since. */
  function modelsLoader(): () => void {
    const id = llmId;
    const run = modelsRequest(
      modelsGate,
      () => window.howdunnit.modelsList(id),
      setModels,
      () => setModelsNote('Could not list models. Check the provider settings above, or type a model name.'),
    );
    return () => {
      setModelsNote(null);
      void run();
    };
  }
  const loadModels = (): void => modelsLoader()();

  useEffect(() => {
    void window.howdunnit.providersList().then((p) => setProviders(p.llm));
    void window.howdunnit.secretsStatus().then(setKeyStatus);
  }, []);

  useEffect(() => {
    resetModels(modelsGate, setModels);
    settingsChanged();
    loadModels();
  }, [llmId, keyStatus]);

  const set = update;
  const onProvider = providerSelectHandler((patch) => {
    // At the event, before the save: a reply for the old provider must not land while the save is on its way.
    settingsChanged();
    setDestinationChanged(true);
    setTypingKey(false); // the key box is made again for the new provider
    modelsGate.invalidate();
    return set(patch);
  });
  /** The stopped account's way out: the provider list goes to the default own-key provider, and focus stays on the list. */
  const chooseOwnKeys = (): void => {
    setAccountChosen(null);
    if (isAccountProviderId(llmId)) onProvider({ target: { value: DEFAULT_PROVIDER } });
    document.getElementById(providerId)?.focus();
  };
  const testConnection = async (): Promise<void> => {
    const show = verifyGate.guard(setVerify);
    show(await verifyCall(() => window.howdunnit.providerVerify('llm', llmId)));
  };

  return (
    <>
      <Group grouped={grouped} title="Connection">
        <div className="field">
          <label className="hd-label" htmlFor={providerId}>
            Provider
          </label>
          <select
            id={providerId}
            className="hd-field"
            data-testid="llm-provider"
            value={shownId}
            onChange={(e) => {
              const id = e.target.value;
              if (isAccountProviderId(id)) {
                setAccountChosen(id === llmId ? null : id);
                return;
              }
              setAccountChosen(null);
              if (id !== llmId) onProvider(e);
            }}
          >
            {listedProviders(providers, hideAccount).map((p) => (
              <option key={p.id} value={p.id}>
                {p.displayName}
              </option>
            ))}
          </select>
          {inUseNote !== null && (
            <div className="hint" data-testid="provider-in-use-note">
              {inUseNote}
            </div>
          )}
        </div>

        {accountShown ? null : spec?.kind === 'address' ? (
          <>
            <div className="field">
              <label className="hd-label" htmlFor={addressId}>
                {spec.field.label}
              </label>
              <CommitInput
                id={addressId}
                className="hd-field"
                placeholder={spec.field.placeholder}
                value={endpointOf(settings, llmId) ?? ''}
                onCommit={(v) => {
                  settingsChanged();
                  setDestinationChanged(true);
                  resetModels(modelsGate, setModels);
                  const reload = modelsLoader(); // guards taken now: a provider change before the save resolves drops its list
                  const saved = set({ llm: { endpoints: { [spec.settingsKey]: { baseURL: v } } } });
                  // `set` never rejects: a refusal is shown as the save sentence and read back inside the saver (settings-save.ts), then it resolves.
                  // Changing the address removes the stored key in main: re-read the badge once the change is saved.
                  if (spec.keyed) void saved.then(() => window.howdunnit.secretsStatus().then(setKeyStatus));
                  // A keyed provider's key re-read changes keyStatus, and the effect then asks again; a keyless one has no such trigger.
                  else void saved.then(reload);
                }}
              />
              <div className="hint">{spec.field.hint}</div>
            </div>
            {spec.keyed && (
              <KeyField
                key={llmId}
                providerId={llmId}
                hasKey={!!keyStatus[llmId]}
                onSaved={setKeyStatus}
                onTypingChange={setTypingKey}
              />
            )}
          </>
        ) : (
          llmProvider?.needsApiKey && (
            <KeyField
              key={llmId}
              providerId={llmId}
              hasKey={!!keyStatus[llmId]}
              onSaved={setKeyStatus}
              onTypingChange={setTypingKey}
            />
          )
        )}
        <AccountPanel
          providers={providers}
          chosen={accountShown}
          inUse={isAccountProviderId(llmId)}
          onOwnKeys={chooseOwnKeys}
        />
        <ProviderNotice
          shown={providerNoticeShown({
            enabled: !!providerNotice && !accountShown,
            destinationChanged,
            hasKey: !!keyStatus[llmId],
            typingKey,
          })}
        />
      </Group>

      {!accountShown && (
        <Group grouped={grouped} title="">
          <div className="field">
            <label className="hd-label" htmlFor={modelId}>
              Model
            </label>
            <div className="row">
              <CommitInput
                id={modelId}
                className="hd-field"
                data-testid="llm-model"
                list="model-options"
                value={settings.llm.model}
                onCommit={(v) => {
                  settingsChanged();
                  void set({ llm: { model: v } });
                }}
              />
              <button className="hd-iconbtn" type="button" onClick={loadModels}>
                <Icon name="refresh" title="Reload models" />
              </button>
            </div>
            {!hideModelHint && modelHint(settings.llm.model) && (
              <div className="hint" data-testid="llm-model-needed">
                {modelHint(settings.llm.model)}
              </div>
            )}
            {modelsNote && <div className="hint">{modelsNote}</div>}
            <datalist id="model-options">
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label ?? m.id}
                </option>
              ))}
            </datalist>
          </div>

          <div className="field">
            <button
              className="hd-btn hd-btn--secondary hd-btn--sm"
              data-testid="llm-test"
              onClick={() => void testConnection()}
            >
              Test connection
            </button>
            <VerifyResultView result={verify} />
          </div>
        </Group>
      )}
    </>
  );
}
