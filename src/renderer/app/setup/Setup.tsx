import React, { useState } from 'react';
import type { VerifyResult } from '../../../shared/types';
import { isAccountProviderId } from '../../../shared/providers';
import type { SettingsProps } from '../useSettings';
import { LlmSection } from '../fields/LlmSection';
import { SttSection } from '../fields/SttSection';
import { useSttName } from '../fields/use-stt-name';
import type { SetupAccountStatus } from '../settings/account-flow';
import { canAdvance, canSkip, finishHint, nextHint, previousStep, type SetupStep } from './setup-steps';

const STEPS: { n: SetupStep; label: string }[] = [
  { n: 1, label: 'Answers' },
  { n: 2, label: 'Transcription' },
];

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
  initialStep = 1,
  saveError = null,
}: SettingsProps & { onFinished: () => void; initialStep?: SetupStep; saveError?: string | null }): React.JSX.Element {
  const [step, setStep] = useState<SetupStep>(initialStep);
  const [llmVerify, setLlmVerify] = useState<VerifyResult | null>(null);
  const [account, setAccount] = useState<{ status: SetupAccountStatus } | null>(null);
  const [sttVerify, setSttVerify] = useState<VerifyResult | null>(null);
  const sttName = useSttName(settings.stt.provider);

  const go = (next: SetupStep): void => {
    setLlmVerify(null);
    setSttVerify(null);
    setStep(next);
  };

  const finish = async (): Promise<void> => {
    // The update is optimistic: start it, then move on, so the saved flag and the view change land in one render.
    const p = update({ setupDone: true });
    onFinished();
    await p;
  };

  const answers = {
    verifyOk: !!llmVerify?.ok,
    modelStored: settings.llm.model.trim() !== '',
    // Only `account:use` makes the account the stored provider.
    account: account ? { status: account.status, inUse: isAccountProviderId(settings.llm.provider) } : null,
  };
  const transcription = { verifyOk: !!sttVerify?.ok, modelStored: true };
  const viaAccount =
    step === 1 ? setupViaAccount(account, settings.llm.provider) : isAccountProviderId(settings.llm.provider);
  const hint = nextHint(answers);
  const doneHint = finishHint(transcription);
  const saveAlert = saveError ? (
    <p className="hd-error body-s" role="alert" data-testid="setup-save-error">
      {saveError}
    </p>
  ) : null;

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
        {STEPS.map(({ n, label }) => (
          <li key={n} className="app-steps__item" aria-current={n === step ? 'step' : undefined}>
            <span className={`app-steps__num ${n === step ? 'app-steps__num--current' : ''}`}>{n}</span>
            <span className="label">{label}</span>
          </li>
        ))}
      </ol>

      {step === 1 && (
        <div className="app-setup__body">
          <LlmSection settings={settings} update={update} onVerify={setLlmVerify} onAccount={setAccount} />
          {hint && (
            <p id="setup-next-hint" className="hd-muted body-s" data-testid="setup-next-hint">
              {hint}
            </p>
          )}
          {saveAlert}
          <div className="app-setup__buttons">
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
