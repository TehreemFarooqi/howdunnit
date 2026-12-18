import React, { useEffect, useRef, useState } from 'react';
import type { VerifyResult } from '../../../shared/types';
import { accountAvailable } from '../../../shared/flavour';
import { isAccountProviderId } from '../../../shared/providers';
import type { SettingsProps } from '../useSettings';
import { LlmSection } from '../fields/LlmSection';
import { SttSection } from '../fields/SttSection';
import { useSttName } from '../fields/use-stt-name';
import { focusViewHeading } from '../focus';
import { Welcome } from '../account/Welcome';
import { Strip } from '../home/EmptyHome';
import {
  KEYS_INTRO,
  backFromStep1,
  canAdvance,
  canSkip,
  finishHint,
  firstStep,
  keysModePatch,
  nextHint,
  previousStep,
  WELCOME,
  type SetupStep,
} from './setup-steps';

/**
 * First-run setup. In the Store build it opens on the welcome page, drawn as the empty home page is: Create account, Sign in, or
 * "Use your own API keys". Sign-in happens on that page, and the app goes home once the account is signed in. With own keys the
 * answers key is needed first: Next waits for a good test of the answers provider, so a project is never connected with that key
 * missing. The transcription key is optional: Finish waits for a good test, and "Skip for now" finishes with no key. Each step's
 * section starts with no result when it is shown, so the button is enabled only by a test the person can see.
 */
export function Setup({
  settings,
  update,
  onFinished,
  initialStep,
  initialIntent,
  accountListed = accountAvailable(),
  saveError = null,
}: SettingsProps & {
  onFinished: () => void;
  initialStep?: SetupStep;
  /** Tests: open the welcome page with the sign-in panel already in place. */
  initialIntent?: 'sign-up' | 'sign-in';
  /** Whether the account is offered, so setup opens on the welcome page. Left out, the build decides (Store build only); tests set it. */
  accountListed?: boolean;
  saveError?: string | null;
}): React.JSX.Element {
  const [stepState, setStepState] = useState<SetupStep | undefined>(initialStep);
  const step: SetupStep = stepState ?? firstStep(accountListed);
  const [llmVerify, setLlmVerify] = useState<VerifyResult | null>(null);
  const [sttVerify, setSttVerify] = useState<VerifyResult | null>(null);
  const sttName = useSttName(settings.stt.provider);

  const go = (next: SetupStep): void => {
    setLlmVerify(null);
    setSttVerify(null);
    setStepState(next);
  };

  const chooseKeys = (): void => {
    const patch = keysModePatch(settings.llm.provider);
    if (patch) void update(patch);
    go(1);
  };
  const backToWelcome = (): void => go(0);

  const finish = async (): Promise<void> => {
    // The update is optimistic: start it, then move on, so the saved flag and the view change land in one render.
    const p = update({ setupDone: true });
    onFinished();
    await p;
  };

  const answers = { verifyOk: !!llmVerify?.ok, modelStored: settings.llm.model.trim() !== '' };
  const transcription = { verifyOk: !!sttVerify?.ok, modelStored: true };
  const back = backFromStep1(accountListed);
  const hint = nextHint(answers);
  const doneHint = finishHint(transcription);
  const saveAlert = saveError ? (
    <p className="hd-error body-s" role="alert" data-testid="setup-save-error">
      {saveError}
    </p>
  ) : null;

  const moved = useRef<number | null>(null);
  useEffect(() => {
    if (moved.current !== null && moved.current !== step) focusViewHeading();
    moved.current = step;
  }, [step]);

  if (step === 0) {
    return (
      <Welcome
        provider={settings.llm.provider}
        initialIntent={initialIntent}
        onSignedIn={() => void finish()}
        onOwnKeys={chooseKeys}
        extra={saveAlert}
      />
    );
  }

  const stepList = (
    <ol className="app-steps">
      {(['Answers', 'Transcription'] as const).map((label, i) => (
        <li key={label} className="app-steps__item" aria-current={i + 1 === step ? 'step' : undefined}>
          <span className={`app-steps__num ${i + 1 === step ? 'app-steps__num--current' : ''}`}>{i + 1}</span>
          <span className="label">{label}</span>
        </li>
      ))}
    </ol>
  );

  const keysBody = (
    <div className="app-setup__body">
      <LlmSection
        settings={settings}
        update={update}
        onVerify={setLlmVerify}
        hideAccount={accountListed}
        hideModelHint
      />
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
  );

  const transcriptionBody = (
    <div className="app-setup__body">
      <p className="body hd-muted">Turns what is said in a meeting into text.</p>
      <SttSection settings={settings} update={update} onVerify={setSttVerify} />
      <p className="body-s hd-muted">
        In a meeting, everything your PC plays, including other apps and notifications, goes to{' '}
        {isAccountProviderId(settings.llm.provider) ? 'your Howdunnit account' : sttName} only while the meeting is on
        and only after you agree. When you ask about what was said, the recent heard turns go with the question to{' '}
        {isAccountProviderId(settings.llm.provider) ? 'your Howdunnit account' : 'your AI provider'}. Nothing heard is
        saved.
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
  );

  // Without the account both screens keep the welcome page's layout, so the page does not change under the person between steps: the
  // answers key's fields where the account buttons would be, then the transcription.
  if (!accountListed) {
    return (
      <div className="home-empty" data-testid="setup">
        <div className="home-empty__text">
          <h1 className="display-l" tabIndex={-1} data-view-heading>
            {WELCOME.heading}
          </h1>
          <p className="body hd-muted">{WELCOME.lead}</p>
          {stepList}
          {step === 1 ? keysBody : transcriptionBody}
        </div>
        <Strip />
      </div>
    );
  }

  return (
    <section className="app-setup" data-testid="setup">
      <h1 className="display-m" tabIndex={-1} data-view-heading>
        {KEYS_INTRO.heading}
      </h1>
      <p className="lead hd-muted">{KEYS_INTRO.lead}</p>

      {stepList}

      {step === 1 && keysBody}

      {step === 2 && transcriptionBody}
    </section>
  );
}
