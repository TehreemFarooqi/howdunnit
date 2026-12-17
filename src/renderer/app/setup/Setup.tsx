import React, { useEffect, useRef, useState } from 'react';
import type { VerifyResult } from '../../../shared/types';
import { accountAvailable } from '../../../shared/flavour';
import { isAccountProviderId } from '../../../shared/providers';
import type { SettingsProps } from '../useSettings';
import { LlmSection } from '../fields/LlmSection';
import { SttSection } from '../fields/SttSection';
import { useSttName } from '../fields/use-stt-name';
import { afterSetupMove, focusViewHeading } from '../focus';
import { AccountPanel } from '../settings/AccountPanel';
import { setupAccountStatus, type SetupAccountStatus } from '../settings/account-flow';
import {
  backFromStep1,
  canAdvance,
  canSkip,
  finishHint,
  firstStep,
  introCopy,
  keysModePatch,
  nextHint,
  previousStep,
  setupIntro,
  shouldFocusNext,
  stepLabels,
  type SetupMode,
  type SetupStep,
} from './setup-steps';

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
  accountListed = accountAvailable(),
  saveError = null,
}: SettingsProps & {
  onFinished: () => void;
  initialStep?: SetupStep;
  initialMode?: SetupMode;
  /** Whether the account is offered, so setup opens on the welcome screen. Left out, the build decides (Store build only); tests set it. */
  accountListed?: boolean;
  saveError?: string | null;
}): React.JSX.Element {
  const [stepState, setStepState] = useState<SetupStep | undefined>(initialStep);
  const [mode, setMode] = useState<SetupMode>(initialMode);
  const [intent, setIntent] = useState<'sign-up' | 'sign-in' | undefined>(undefined);
  const step: SetupStep = stepState ?? firstStep(accountListed);
  const [llmVerify, setLlmVerify] = useState<VerifyResult | null>(null);
  const [account, setAccount] = useState<{ status: SetupAccountStatus } | null>(null);
  const [sttVerify, setSttVerify] = useState<VerifyResult | null>(null);
  const sttName = useSttName(settings.stt.provider);

  const go = (next: SetupStep): void => {
    setLlmVerify(null);
    setSttVerify(null);
    setFocusNext(false);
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
  const intro =
    step === 0
      ? null
      : introCopy(setupIntro({ step, accountListed, mode, account, storedProvider: settings.llm.provider }));
  const hint = nextHint(answers);
  const doneHint = finishHint(transcription);
  const saveAlert = saveError ? (
    <p className="hd-error body-s" role="alert" data-testid="setup-save-error">
      {saveError}
    </p>
  ) : null;

  const nextEnabled = canAdvance(1, answers);
  const nextButton = useRef<HTMLButtonElement>(null);
  const [focusNext, setFocusNext] = useState(false);
  // After the account was used at once, focus goes to Next as soon as it is enabled, not to Sign out.
  useEffect(() => {
    if (!shouldFocusNext({ pending: focusNext, step, enabled: nextEnabled })) return;
    nextButton.current?.focus();
    setFocusNext(false);
  }, [focusNext, step, nextEnabled]);

  const moved = useRef<{ step: number; mode: string } | null>(null);
  useEffect(() => {
    const here = { step, mode };
    if (afterSetupMove(moved.current, here) === 'heading') focusViewHeading();
    moved.current = here;
  }, [step, mode]);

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
        {intro?.heading}
      </h1>
      <p className="lead hd-muted">{intro?.lead}</p>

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
                listed
                chosen
                inUse={isAccountProviderId(settings.llm.provider)}
                layout="plain"
                startIntent={intent}
                autoUse
                onAutoUsed={() => setFocusNext(true)}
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
              ref={nextButton}
              data-testid="setup-next"
              disabled={!nextEnabled}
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
