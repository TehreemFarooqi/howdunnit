import React, { useEffect, useReducer, useRef } from 'react';
import type { MeetingDisclosure } from '../../../shared/types';
import { Icon, Mark } from '../../common/design/Icon';
import { PrivacyLink } from '../../common/PrivacyLink';
import { SettingSwitch } from '../settings/controls';
import { AUTO_ANSWER_SWITCH, MICROPHONE_SWITCH } from '../settings/meeting-switch-words';
import { ScreenShareSwitch } from '../settings/screen-share-switch';
import type { SettingsProps } from '../useSettings';
import { AudioCheck, useAudioCheck } from '../audio-test/AudioCheck';
import { afterMeetingStartChange } from '../focus';
import type { AccountView } from '../account/account-view';
import { SignInInPlace } from '../account/SignInInPlace';
import {
  agreeToStart,
  changeSwitch,
  loadWords,
  meetingStartReducer,
  type Flight,
  type MeetingStartState,
  type ReadToken,
  type SwitchName,
} from './meeting-start';

export interface MeetingStartViewProps {
  projectName: string;
  state: MeetingStartState;
  /** The switches as the settings hold them; used until the words have loaded, after which the words' own values are shown. */
  settingsMicrophone: boolean;
  settingsAutoAnswer: boolean;
  settingsHideFromScreenShare: boolean;
  /** Start meeting was pressed and the transcription key is not stored (it was removed while this screen was open): the same as the card's Start meeting with no key. */
  onNeedsKey: () => void;
  onBack: () => void;
  onMicrophone: (next: boolean) => void;
  onAutoAnswer: (next: boolean) => void;
  onHideFromScreenShare: (next: boolean) => void;
  onAgree: () => void;
  /** Goes to Settings, Answers: the way out when no answers provider is usable. */
  onOpenSettings: () => void;
  /** Read the words again after they could not be read. */
  onRetry: () => void;
  /** Nobody is signed in to the account that answers: the block offers Sign in here instead of a trip to Settings. */
  signedOut?: boolean;
  /** The Start meeting button, so the screen can move focus to it. */
  startRef?: React.Ref<HTMLButtonElement>;
  /** The audio check block, drawn between the switches and the words. Absent in a plain draw of the screen. */
  audioCheck?: (microphone: boolean) => React.ReactNode;
}

const disclosureOf = (s: MeetingStartState): MeetingDisclosure | null =>
  s.step === 'ready' || s.step === 'agreeing' ? s.disclosure : null;

/** What the screen draws, from plain props. The short map of what is sent where is the one main wrote. */
export function MeetingStartView(p: MeetingStartViewProps): React.JSX.Element {
  const d = disclosureOf(p.state);
  const agreeing = p.state.step === 'agreeing';
  const busy = p.state.step === 'ready' ? p.state.busy : null;
  // The switches and Start wait while a call is in flight, from a click until the words for the new settings have arrived, and while the
  // words are read again after a refusal.
  const waiting = agreeing || busy !== null;
  const failed = p.state.step === 'failed';
  const error = p.state.step === 'ready' ? p.state.error : p.state.step === 'failed' ? p.state.message : null;
  const shown = (which: SwitchName, fromWords: boolean | undefined, fromSettings: boolean): boolean =>
    busy?.kind === 'switch' && busy.which === which ? busy.value : (fromWords ?? fromSettings);
  const microphone = shown('microphone', d?.microphone, p.settingsMicrophone);
  const autoAnswer = shown('autoAnswer', d?.autoAnswer, p.settingsAutoAnswer);
  const hideFromScreenShare = shown('hideFromScreenShare', d?.hideFromScreenShare, p.settingsHideFromScreenShare);
  // What is missing is decided from the field main sends (`blocked`), never from a sentence. A missing transcription key is not a block here:
  // the screen is reached only when a key is stored, and if it was removed since, Start meeting opens Settings, Transcription.
  const missing = !!d && !!d.blocked;
  // Where the person is already looking: under the heading when nothing can start, above the Start button otherwise.
  const errorRef = useRef<HTMLParagraphElement>(null);
  // Driven by the refusal counter, not by the sentence: a second refusal with the same words scrolls again.
  const errorSeq = p.state.step === 'ready' || p.state.step === 'agreeing' ? (p.state.errorSeq ?? 0) : 0;
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error, errorSeq]);
  const errorLine = error ? (
    <p ref={errorRef} className="body-s hd-error meeting-start__error" role="alert" data-testid="meeting-error">
      <Mark kind="cross" size={14} />
      <span>{error}</span>
    </p>
  ) : null;
  const blockedBlock = d?.blocked ? (
    <div className="meeting-start__actions">
      <p className="body-s hd-error meeting-start__error" role="alert" data-testid="meeting-blocked">
        <Mark kind="cross" size={14} />
        <span>{d.blocked}</span>
      </p>
      {p.signedOut ? (
        <SignInInPlace />
      ) : (
        <button
          type="button"
          className="hd-btn hd-btn--secondary"
          data-testid="meeting-open-settings"
          onClick={p.onOpenSettings}
        >
          Open Settings
        </button>
      )}
    </div>
  ) : null;
  return (
    <main className="meeting-start" data-testid="meeting-start">
      <div className="meeting-start__inner">
        <div className="meeting-start__top">
          <button type="button" className="hd-iconbtn" aria-label="Back" data-testid="meeting-back" onClick={p.onBack}>
            <Icon name="back" />
          </button>
          <h1 className="title meeting-start__title" tabIndex={-1} data-view-heading>
            {`Start a meeting for ${d?.projectName ?? p.projectName}`}
          </h1>
        </div>
        {blockedBlock}
        {failed && errorLine}
        {failed && (
          <div className="meeting-start__actions">
            <button type="button" className="hd-btn hd-btn--secondary" data-testid="meeting-retry" onClick={p.onRetry}>
              Try again
            </button>
          </div>
        )}
        <div className="meeting-start__switches">
          <SettingSwitch
            label={MICROPHONE_SWITCH.label}
            tip={MICROPHONE_SWITCH.tip}
            checked={microphone}
            onChange={p.onMicrophone}
            disabled={waiting}
            testId="meeting-microphone"
          />
          <SettingSwitch
            label={AUTO_ANSWER_SWITCH.label}
            tip={AUTO_ANSWER_SWITCH.tip}
            checked={autoAnswer}
            onChange={p.onAutoAnswer}
            disabled={waiting}
            testId="meeting-auto-answer"
          />
          <ScreenShareSwitch
            checked={hideFromScreenShare}
            onChange={p.onHideFromScreenShare}
            disabled={waiting}
            testId="meeting-hide-from-share"
          />
        </div>

        {p.audioCheck?.(microphone)}

        <hr className="meeting-start__rule" />

        {p.state.step === 'loading' && (
          <p className="hd-visually-hidden" role="status">
            Reading what will happen…
          </p>
        )}
        {d && (
          <>
            <dl
              className={`meeting-start__map body-s hd-muted${busy ? ' meeting-start__map--busy' : ''}`}
              aria-busy={busy ? true : undefined}
              data-testid="meeting-disclosure"
            >
              {d.map.map((row) => (
                <div key={row.label} className="meeting-start__row">
                  <dt className="meeting-start__where">{row.label}</dt>
                  <dd className="meeting-start__what">{row.text}</dd>
                </div>
              ))}
            </dl>
            <p className="body-s hd-muted meeting-start__note" data-testid="meeting-note">
              {d.note}
            </p>
            <PrivacyLink />
          </>
        )}

        {!missing && !failed && (
          <>
            {errorLine}
            <div className="meeting-start__actions">
              <button
                type="button"
                ref={p.startRef}
                className="hd-btn hd-btn--primary"
                data-testid="meeting-agree"
                disabled={d === null || waiting}
                onClick={d?.needsKey ? p.onNeedsKey : p.onAgree}
              >
                {agreeing ? 'Starting…' : 'Start meeting'}
              </button>
            </div>
          </>
        )}
      </div>
    </main>
  );
}

export interface MeetingStartProps extends SettingsProps {
  projectName: string;
  /** The project's id: sent to main with the words' request and with the agreement. */
  projectId: string;
  onBack: () => void;
  onOpenSettings: () => void;
  /** The transcription key is gone: the same as Start meeting on the card with no key (Settings, Transcription, with a banner). */
  onNeedsKey: () => void;
  /** The account state; its changes make the words be read again, so a sign-in here unblocks Start meeting. */
  account?: AccountView;
  /** How many `meeting:ended` events the page has seen so far; read when Start is pressed (see `noticeAfterAgree`). */
  mark: () => number;
  /** The start was accepted. The window hides by itself once the app is listening; the page only goes back to Home. */
  onAgreed: (markAtPress: number) => void;
}

/** The screen that asks for the agreement to listen: it reads main's words, shows them, and sends back their fingerprint. */
export function MeetingStart({
  settings,
  update,
  projectName,
  projectId,
  onBack,
  onOpenSettings,
  onNeedsKey,
  mark,
  onAgreed,
  account = 'off',
}: MeetingStartProps): React.JSX.Element {
  const [state, dispatch] = useReducer(meetingStartReducer, {
    step: 'loading',
  } as MeetingStartState);
  const token = useRef<ReadToken>({ current: 0 }).current;
  const flight = useRef<Flight>({ busy: false }).current;
  const startRef = useRef<HTMLButtonElement>(null);
  const previous = useRef<MeetingStartState>(state);
  const api = window.howdunnit;
  // The audio check ends before Start meeting is sent and when the screen goes away (the hook ends it).
  const audio = useAudioCheck();

  useEffect(() => {
    void loadWords(api, projectId, dispatch, token);
    return () => {
      // Leaving the screen drops any read still on its way.
      token.current++;
    };
  }, [api, projectId, token]);

  // The account changed (a sign-in on this screen, or a session that ended): the words are read again, since what blocks Start comes from them.
  const lastAccount = useRef(account);
  useEffect(() => {
    if (lastAccount.current === account) return;
    lastAccount.current = account;
    void loadWords(api, projectId, dispatch, token);
  }, [account, api, projectId, token]);

  // After a refusal, focus goes to Start once it is enabled.
  useEffect(() => {
    if (afterMeetingStartChange(previous.current, state) === 'start') startRef.current?.focus();
    previous.current = state;
  }, [state]);

  const change = (which: SwitchName, next: boolean): void => {
    void changeSwitch({ api, projectId, save: update, state, dispatch, token, flight }, which, next);
  };

  return (
    <MeetingStartView
      projectName={projectName}
      state={state}
      settingsMicrophone={settings.meeting.microphone}
      settingsAutoAnswer={settings.meeting.autoAnswer}
      settingsHideFromScreenShare={settings.meeting.hideFromScreenShare}
      onNeedsKey={onNeedsKey}
      onBack={onBack}
      onOpenSettings={onOpenSettings}
      signedOut={account === 'signed-out'}
      onMicrophone={(next) => change('microphone', next)}
      onAutoAnswer={(next) => change('autoAnswer', next)}
      onHideFromScreenShare={(next) => change('hideFromScreenShare', next)}
      audioCheck={(microphone) => (
        <AudioCheck
          audio={audio}
          settings={settings}
          update={update}
          microphone={microphone}
          disabled={state.step === 'agreeing'}
        />
      )}
      onAgree={() => {
        audio.stop();
        void agreeToStart({ api, projectId, state, dispatch, token, flight, mark, onAgreed });
      }}
      onRetry={() => {
        dispatch({ type: 'retry' });
        void loadWords(api, projectId, dispatch, token);
      }}
      startRef={startRef}
    />
  );
}
