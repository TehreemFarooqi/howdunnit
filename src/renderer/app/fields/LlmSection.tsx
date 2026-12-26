import React, { useEffect, useId, useRef, useState } from 'react';
import type { ModelInfo, ProviderInfo, VerifyResult } from '../../../shared/types';
import { endpointOf } from '../../../shared/provider-endpoints';
import { ollamaHint } from '../../../shared/provider-specs/ollama';
import { rendererPlatform } from '../../common/host-platform';
import { specOf } from '../../../shared/providers';
import { Icon, Mark } from '../../common/design/Icon';
import { cleanIpcError } from '../../common/format';
import { requestGate } from '../../common/request-gate';
import { modelsRequest, resetModels } from './models-request';
import { Success } from '../../common/Success';
import type { SettingsProps } from '../useSettings';
import { SettingsGroup } from '../settings/controls';
import { addressProblem } from './address-check';
import { CommitInput } from './CommitInput';
import { KeyField, unsavedKeyResult } from './KeyField';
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

/** The answer-provider fields: provider, key or endpoint, model and a Test button. Used by the Answers section in Settings and by first-run setup. */
export function LlmSection({
  settings,
  update,
  onVerify,
  grouped,
  providerNotice,
  hideModelHint,
}: SettingsProps & {
  /** Called with each test result, and with null when a change makes the last result stale. */
  onVerify?: (r: VerifyResult | null) => void;
  /** Settings: the fields sit in two groups, the provider and the model. First-run setup draws them plain. */
  grouped?: boolean;
  /** Settings: say in one line, when the provider, its address or its key is about to change, that prepared projects follow it. */
  providerNotice?: boolean;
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

  const providerId = useId();
  const addressId = useId();
  const modelId = useId();
  const llmId = settings.llm.provider;
  const llmProvider = providers.find((p) => p.id === llmId);
  const spec = specOf(llmId);

  // A reply is shown only for the settings it was asked about: each change that makes earlier replies stale invalidates these.
  const [modelsGate] = useState(requestGate);
  const [verifyGate] = useState(requestGate);
  /** The address field holds text that was refused: the stored address is another one. */
  const addressRefused = useRef(false);
  /** The last change on its way to main: a test waits for it, so it is the new value that is tested. */
  const saving = useRef<Promise<unknown>>(Promise.resolve());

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
    settingsChanged();
  }, [llmId]);

  // A key re-read after an address change must not drop the test already asked for that address; a key saved by hand does (onKeySaved).
  useEffect(() => {
    resetModels(modelsGate, setModels);
    loadModels();
  }, [llmId, keyStatus]);

  const onKeySaved = (status: Record<string, boolean>): void => {
    settingsChanged();
    setKeyStatus(status);
  };

  const set = (patch: Parameters<typeof update>[0]): Promise<unknown> => (saving.current = update(patch));
  const onProvider = providerSelectHandler((patch) => {
    // At the event, before the save: a reply for the old provider must not land while the save is on its way.
    settingsChanged();
    setDestinationChanged(true);
    setTypingKey(false); // the key box is made again for the new provider
    addressRefused.current = false; // and so is the address field
    modelsGate.invalidate();
    return set(patch);
  });
  const testConnection = async (): Promise<void> => {
    const show = verifyGate.guard(setVerify);
    if (addressRefused.current)
      return show({ ok: false, message: 'Correct the address first, then test the connection.' });
    if (typingKey) return show(unsavedKeyResult(!!keyStatus[llmId]));
    await saving.current;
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
            value={llmId}
            onChange={(e) => {
              if (e.target.value !== llmId) onProvider(e);
            }}
          >
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.displayName}
              </option>
            ))}
          </select>
        </div>

        {spec?.kind === 'address' ? (
          <>
            <div className="field">
              <label className="hd-label" htmlFor={addressId}>
                {spec.field.label}
              </label>
              <CommitInput
                key={llmId}
                id={addressId}
                check={(v) => addressProblem(spec.settingsKey, v)}
                onRefused={(refused) => {
                  addressRefused.current = refused;
                  // A result from the stored address says nothing about the text in the field.
                  if (refused) settingsChanged();
                }}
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
              <div className="hint">{spec.id === 'ollama' ? ollamaHint(rendererPlatform()) : spec.field.hint}</div>
            </div>
            {spec.keyed && (
              <KeyField
                key={llmId}
                providerId={llmId}
                hasKey={!!keyStatus[llmId]}
                onSaved={onKeySaved}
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
              onSaved={onKeySaved}
              onTypingChange={setTypingKey}
            />
          )
        )}
        <ProviderNotice
          shown={providerNoticeShown({
            enabled: !!providerNotice,
            destinationChanged,
            hasKey: !!keyStatus[llmId],
            typingKey,
          })}
        />
      </Group>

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
              maxLength={128}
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
            // A field being typed in keeps the focus until the click has landed: the sentence its blur may add would move the button away.
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.currentTarget.focus(); // the field commits now, before the test
              void testConnection();
            }}
          >
            Test connection
          </button>
          <VerifyResultView result={verify} />
        </div>
      </Group>
    </>
  );
}
