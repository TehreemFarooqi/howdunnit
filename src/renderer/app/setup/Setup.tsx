import React, { useEffect, useRef, useState } from 'react';
import type { ProviderInfo, VerifyResult } from '../../../shared/types';
import { isAccountProviderId } from '../../../shared/providers';
import type { SettingsProps } from '../useSettings';
import { LlmSection } from '../fields/LlmSection';
import { SttSection } from '../fields/SttSection';
import { useSttName } from '../fields/use-stt-name';
import { cleanIpcError } from '../../common/format';
import { afterSetupMove, focusViewHeading } from '../focus';
import { AccountPanel, hasAccountProvider } from '../settings/AccountPanel';
import { setupAccountStatus, type SetupAccountStatus } from '../settings/account-flow';
import {
  backFromStep1,
  canAdvance,
  canSkip,
  finishHint,
  firstStep,
  keysModePatch,
  nextHint,
  previousStep,
  stepLabels,
  type SetupMode,
  type SetupStep,
} from './setup-steps';

/** Whether first-run setup reads as the account: it is the provider shown in step 1 (`account` is told only then) or the stored one. */
export const setupViaAccount = (account: { status: SetupAccountStatus } | null, storedProvider: string): boolean =>
  account !== null || isAccountProviderId(storedProvider);

/**
 * First-run setup. The answers key is needed before anything else: Next waits for a good test of the answers provider,
 * so a project is never connected with that key missing. The transcription key is optional: Finish waits for a good
 * test, and "Skip for now" finishes with no key. Each step's section starts with
 * no result when it is shown, so the button is enabled only by a test the person can see.
 */
export function Setup({
  settings,
  update,
  onFinished,
  initialStep,
  initialMode = 'keys',
  accountListed: listedProp,
  saveError = null,
}: SettingsProps & {
  onFinished: () => void;
  initialStep?: SetupStep;
  initialMode?: SetupMode;
  /** Whether the provider list has the account (Store build). Left out, setup asks main; tests and the e2e path may set it. */
  accountListed?: boolean;
  saveError?: string | null;
}): React.JSX.Element {
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [listed, setListed] = useState<boolean | null>(listedProp ?? null);
  const [listError, setListError] = useState<string | null>(null);
  const [listTry, setListTry] = useState(0);
  useEffect(() => {
    // The account panel needs the list even when the caller already said whether the account is in it.
    setListError(null);
    void window.howdunnit.providersList().then(
      (p) => {
        setProviders(p.llm);
        if (listedProp === undefined) setListed(hasAccountProvider(p.llm));
      },
      (err: unknown) => {
        if (listedProp === undefined) setListError(cleanIpcError(err));
      },
    );
  }, [listedProp, listTry]);
  const [stepState, setStepState] = useState<SetupStep | undefined>(initialStep);
  const [mode, setMode] = useState<SetupMode>(initialMode);
  const [intent, setIntent] = useState<'sign-up' | 'sign-in' | undefined>(undefined);
  const step: SetupStep | null = stepState ?? (listed === null ? null : firstStep(listed));
  const accountListed = listed === true;
  const [llmVerify, setLlmVerify] = useState<VerifyResult | null>(null);
  const [account, setAccount] = useState<{ status: SetupAccountStatus } | null>(null);
  const [sttVerify, setSttVerify] = useState<VerifyResult | null>(null);
  const sttName = useSttName(settings.stt.provider);

  const go = (next: SetupStep): void => {
    setLlmVerify(null);
    setSttVerify(null);
    setStepState(next);
  };

  const chooseAccount = (chosen: 'sign-up' | 'sign-in'): void => {
    setMode('account');
    setIntent(chosen);
    go(1);
  };
  const chooseKeys = (): void => {
    const patch = keysModePatch(settings.llm.provider);
    if (patch) void update(patch);
    setAccount(null);
    setMode('keys');
    go(1);
  };
  const backToWelcome = (): void => {
    setAccount(null);
    go(0);
  };

  const finish = async (): Promise<void> => {
    // The update is optimistic: start it, then move on, so the saved flag and the view change land in one render.
    const p = update({ setupDone: true });
    onFinished();
    await p;
  };

  const inAccountMode = accountListed && mode === 'account';
  const back = backFromStep1(accountListed);
  const labels = stepLabels(inAccountMode ? 'account' : 'keys');
  const answers = {
    verifyOk: !!llmVerify?.ok,
    modelStored: settings.llm.model.trim() !== '',
    // Only `account:use` makes the account the stored provider.
    account:
      inAccountMode || account
        ? { status: account?.status ?? 'signed-out', inUse: isAccountProviderId(settings.llm.provider) }
        : null,
  };
  const transcription = { verifyOk: !!sttVerify?.ok, modelStored: true };
  const viaAccount =
    step === 1
      ? inAccountMode || (!accountListed && setupViaAccount(account, settings.llm.provider))
      : isAccountProviderId(settings.llm.provider);
  const hint = nextHint(answers);
  const doneHint = finishHint(transcription);
  const saveAlert = saveError ? (
    <p className="hd-error body-s" role="alert" data-testid="setup-save-error">
      {saveError}
    </p>
  ) : null;

  const moved = useRef<{ step: number; mode: string } | null>(null);
  useEffect(() => {
    if (step === null) return;
    const here = { step, mode };
    if (afterSetupMove(moved.current, here) === 'heading') focusViewHeading();
    moved.current = here;
  }, [step, mode]);

  if (step === null) {
    return (
      <section className="app-setup" data-testid="setup">
        {listError && (
          <>
            <p className="hd-error body-s" role="alert" data-testid="setup-list-error">
              {listError}
            </p>
            <div>
              <button
                className="hd-btn hd-btn--secondary"
                data-testid="setup-list-retry"
                onClick={() => setListTry((n) => n + 1)}
              >
                Try again
              </button>
            </div>
          </>
        )}
      </section>
    );
  }

  if (step === 0) {
    return (
      <section className="app-setup" data-testid="setup">
        <h1 className="display-m" tabIndex={-1} data-view-heading>
          You dunnit. Now for the how.
        </h1>
        <p className="lead hd-muted">
          Your code is read on this PC. With an account, redacted parts go through Howdunnit's server to Anthropic when
          you prepare a project and with each question. No API key needed.
        </p>
        <div className="app-setup__welcome">
          <button
            className="hd-btn hd-btn--primary"
            data-testid="welcome-create"
            onClick={() => chooseAccount('sign-up')}
          >
            Create account
          </button>
          <button
            className="hd-btn hd-btn--secondary"
            data-testid="welcome-sign-in"
            onClick={() => chooseAccount('sign-in')}
          >
            Sign in
          </button>
        </div>
        <div>
          <button className="hd-btn hd-btn--link" data-testid="welcome-own-keys" onClick={chooseKeys}>
            Use your own API keys
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="app-setup" data-testid="setup">
      <h1 className="display-m" tabIndex={-1} data-view-heading>
        {viaAccount ? 'Sign in to get started.' : "One key and you're in."}
      </h1>
      <p className="lead hd-muted">
        {viaAccount
          ? "Your code is read on this PC. Redacted parts go through Howdunnit's server to Anthropic, when you prepare a project and with each question."
          : 'Your code is read on this PC. Redacted parts go to the AI provider you choose, when you prepare a project and with each question.'}
      </p>

      <ol className="app-steps">
        {([1, 2] as const).map((n) => (
          <li key={n} className="app-steps__item" aria-current={n === step ? 'step' : undefined}>
            <span className={`app-steps__num ${n === step ? 'app-steps__num--current' : ''}`}>{n}</span>
            <span className="label">{labels[n - 1]}</span>
          </li>
        ))}
      </ol>

      {step === 1 && (
        <div className="app-setup__body">
          {inAccountMode ? (
            <>
              <AccountPanel
                providers={providers}
                chosen
                inUse={isAccountProviderId(settings.llm.provider)}
                layout="plain"
                startIntent={intent}
                autoUse
                onStatus={(s) => setAccount({ status: setupAccountStatus(s) })}
              />
              <div>
                <button className="hd-btn hd-btn--link" data-testid="setup-own-keys" onClick={chooseKeys}>
                  Use your own API keys instead
                </button>
              </div>
            </>
          ) : (
            <LlmSection
              settings={settings}
              update={update}
              onVerify={setLlmVerify}
              onAccount={setAccount}
              hideAccount={accountListed}
            />
          )}
          {hint && (
            <p id="setup-next-hint" className="hd-muted body-s" data-testid="setup-next-hint">
              {hint}
            </p>
          )}
          {saveAlert}
          <div className="app-setup__buttons">
            {back !== null && (
              <button className="hd-btn hd-btn--link" data-testid="setup-back-welcome" onClick={backToWelcome}>
                Back
              </button>
            )}
            <button
              className="hd-btn hd-btn--primary"
              data-testid="setup-next"
              disabled={!canAdvance(1, answers)}
              aria-describedby={hint ? 'setup-next-hint' : undefined}
              onClick={() => go(2)}
            >
              Next
            </button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="app-setup__body">
          <p className="body hd-muted">Turns what is said in a meeting into text.</p>
          <SttSection settings={settings} update={update} onVerify={setSttVerify} />
          <p className="body-s hd-muted">
            In a meeting, everything your PC plays, including other apps and notifications, goes to {sttName} only while
            the meeting is on and only after you agree. When you ask about what was said, the recent heard turns go with
            the question to{' '}
            {isAccountProviderId(settings.llm.provider) ? "Anthropic, through Howdunnit's server" : 'your AI provider'}.
            Nothing heard is saved.
          </p>
          {doneHint && (
            <p id="setup-finish-hint" className="hd-muted body-s" data-testid="setup-finish-hint">
              {doneHint}
            </p>
          )}
          {saveAlert}
          <div className="app-setup__buttons">
            <button className="hd-btn hd-btn--link" data-testid="setup-back" onClick={() => go(previousStep(2))}>
              Back
            </button>
            {canSkip(2) && (
              <button className="hd-btn hd-btn--secondary" data-testid="setup-skip" onClick={() => void finish()}>
                Skip for now
              </button>
            )}
            <button
              className="hd-btn hd-btn--primary"
              data-testid="setup-finish"
              disabled={!canAdvance(2, transcription)}
              aria-describedby={doneHint ? 'setup-finish-hint' : undefined}
              onClick={() => void finish()}
            >
              Finish
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
