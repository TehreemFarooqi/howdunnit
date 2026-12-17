import React, { useEffect, useRef, useState } from 'react';
import type { VerifyResult } from '../../../shared/types';
import { accountAvailable } from '../../../shared/flavour';
import { isAccountProviderId } from '../../../shared/providers';
import type { SettingsProps } from '../useSettings';
import { LlmSection } from '../fields/LlmSection';
import { SttSection } from '../fields/SttSection';
import { useSttName } from '../fields/use-stt-name';
import { afterSetupMove, focusViewHeading } from '../focus';
import { Strip } from '../home/EmptyHome';
import { AccountPanel } from '../settings/AccountPanel';
import { setupAccountStatus, type SetupAccountStatus } from '../settings/account-flow';
import {
  KEYS_INTRO,
  backFromStep1,
  canAdvance,
  canSkip,
  finishHint,
  PANEL_CLOSED,
  finishesSetup,
  firstStep,
  keysModePatch,
  nextHint,
  previousStep,
  type SetupStep,
} from './setup-steps';

/** Focuses the first control inside `root` once it is drawn (the panel reads the account first), trying again for a short while. */
function focusFirstControl(root: () => HTMLElement | null): void {
  let tries = 0;
  const attempt = (): void => {
    const target = root()?.querySelector<HTMLElement>('button:not([disabled]), input:not([disabled])');
    if (target) {
      target.focus();
      return;
    }
    if (++tries < 60) requestAnimationFrame(attempt);
  };
  attempt();
}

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
  /** Set once Create account or Sign in was pressed: the panel then stands in place of the buttons. */
  const [intent, setIntent] = useState<'sign-up' | 'sign-in' | undefined>(initialIntent);
  const step: SetupStep = stepState ?? firstStep(accountListed);
  const [llmVerify, setLlmVerify] = useState<VerifyResult | null>(null);
  const [account, setAccount] = useState<SetupAccountStatus>('signed-out');
  const [sttVerify, setSttVerify] = useState<VerifyResult | null>(null);
  const sttName = useSttName(settings.stt.provider);
  const signInButton = useRef<HTMLButtonElement>(null);
  const panelRoot = useRef<HTMLDivElement>(null);

  const go = (next: SetupStep): void => {
    setLlmVerify(null);
    setSttVerify(null);
    setStepState(next);
  };

  const chooseAccount = (chosen: 'sign-up' | 'sign-in'): void => {
    setIntent(chosen);
  };
  const closePanel = (): void => {
    setIntent(PANEL_CLOSED.intent);
    setAccount(PANEL_CLOSED.account);
  };
  const chooseKeys = (): void => {
    const patch = keysModePatch(settings.llm.provider);
    if (patch) void update(patch);
    closePanel();
    go(1);
  };
  const backToWelcome = (): void => {
    closePanel();
    go(0);
  };

  const finish = async (): Promise<void> => {
    // The update is optimistic: start it, then move on, so the saved flag and the view change land in one render.
    const p = update({ setupDone: true });
    onFinished();
    await p;
  };

  // A signed-in account ends setup: the app goes home, where Connect a project is. Once only.
  const finished = useRef(false);
  const accountDone = finishesSetup({ status: account, inUse: isAccountProviderId(settings.llm.provider) });
  useEffect(() => {
    if (!accountDone || finished.current || step !== 0) return;
    finished.current = true;
    void finish();
  }, [accountDone, step]);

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

  const panel = step === 0 && intent !== undefined;
  const moved = useRef<{ step: number; panel: boolean } | null>(null);
  useEffect(() => {
    const here = { step, panel };
    const move = afterSetupMove(moved.current, here);
    if (move === 'heading') focusViewHeading();
    else if (move === 'panel')
      focusFirstControl(() => panelRoot.current?.querySelector<HTMLElement>('.app-account') ?? null);
    else if (move === 'sign-in') signInButton.current?.focus();
    moved.current = here;
  }, [step, panel]);

  if (step === 0) {
    return (
      <div className="home-empty" data-testid="setup">
        <div className="home-empty__text">
          <h1 className="display-l" tabIndex={-1} data-view-heading>
            You dunnit. Now for the how.
          </h1>
          <p className="body hd-muted">
            Sign in and Howdunnit reads your project&apos;s code and its Claude Code and Cursor history, writes project
            notes, and answers questions about the project in your meetings. Your code is read on this PC; redacted
            parts go through Howdunnit&apos;s server to Anthropic.
          </p>
          {intent === undefined ? (
            <>
              <div className="app-setup__welcome">
                <button
                  className="hd-btn hd-btn--primary"
                  data-testid="welcome-create"
                  onClick={() => chooseAccount('sign-up')}
                >
                  Create account
                </button>
                <button
                  ref={signInButton}
                  className="hd-btn hd-btn--secondary"
                  data-testid="welcome-sign-in"
                  onClick={() => chooseAccount('sign-in')}
                >
                  Sign in
                </button>
              </div>
              <button className="hd-btn hd-btn--link" data-testid="welcome-own-keys" onClick={chooseKeys}>
                Use your own API keys
              </button>
            </>
          ) : (
            <div ref={panelRoot} className="home-empty__panel">
              <AccountPanel
                listed
                chosen
                inUse={isAccountProviderId(settings.llm.provider)}
                layout="plain"
                startIntent={intent}
                autoUse
                hideIntro
                onStatus={(s) => setAccount(setupAccountStatus(s))}
              />
              {saveAlert}
              <button className="hd-btn hd-btn--link" data-testid="welcome-back" onClick={closePanel}>
                Back
              </button>
            </div>
          )}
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

      <ol className="app-steps">
        {(['Answers', 'Transcription'] as const).map((label, i) => (
          <li key={label} className="app-steps__item" aria-current={i + 1 === step ? 'step' : undefined}>
            <span className={`app-steps__num ${i + 1 === step ? 'app-steps__num--current' : ''}`}>{i + 1}</span>
            <span className="label">{label}</span>
          </li>
        ))}
      </ol>

      {step === 1 && (
        <div className="app-setup__body">
          <LlmSection settings={settings} update={update} onVerify={setLlmVerify} hideAccount={accountListed} />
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
