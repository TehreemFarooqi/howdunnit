import React, { useCallback, useEffect, useId, useReducer, useRef } from 'react';
import type { SavedMicrophone } from '../../common/devices';
import { useMicrophones } from './microphones';
import { rendererPlatform } from '../../common/host-platform';
import { hostPlatformOf, systemAudioName } from '../../../shared/platform';
import { Mark } from '../../common/design/Icon';
import { Success } from '../../common/Success';
import type { Settings } from '../../../shared/types';
import type { SettingsProps } from '../useSettings';
import {
  AudioTest,
  initialAudioTest,
  type AudioTestApi,
  type AudioTestState,
  type SourceState,
  type StartOptions,
  type TestSource,
} from './audio-test';

/** The sentences of the block. Each is plain and says only what the code does. */
export const AUDIO_CHECK_WORDS = {
  heading: 'Check your audio',
  test: 'Test audio',
  stop: 'Stop test',
  pc: 'PC audio',
  mic: 'Microphone',
  defaultMic: 'Windows default',
  pcHeard: 'PC audio heard',
  micHeard: 'Microphone heard',
  micInstruction: 'Speak to check your microphone.',
  pcChime: 'Plays a short chime.',
  pcAnySound: 'Play any sound to check PC audio.',
  pcError: 'PC audio could not be opened.',
  micError: 'The microphone could not be opened.',
  timeout: 'The test stopped after 30 seconds.',
  fellBack: 'The saved microphone was not found, so the default one is listening.',
} as const;

type AudioCheckWords = { [K in keyof typeof AUDIO_CHECK_WORDS]: string };

/** macOS never asks for a refused permission again, and uses one turned on again only after the app is reopened. */
const macTurnOn = (list: string): string =>
  `If you did not allow it, turn Howdunnit on in System Settings, Privacy & Security, ${list}, then quit and reopen Howdunnit.`;

/** macOS names Mac audio and the Mac default, and says where a refused permission is turned on. Every other host keeps the Windows sentences. */
function audioCheckWords(platform: string): AudioCheckWords {
  const audio = systemAudioName(platform);
  return {
    ...AUDIO_CHECK_WORDS,
    pc: audio,
    defaultMic:
      hostPlatformOf(platform) === 'darwin'
        ? 'Mac default'
        : hostPlatformOf(platform) === 'linux'
          ? 'System default'
          : AUDIO_CHECK_WORDS.defaultMic,
    pcHeard: `${audio} heard`,
    pcAnySound: `Play any sound to check ${audio}.`,
    pcError: `${audio} could not be opened.`,
    ...(hostPlatformOf(platform) === 'darwin' && {
      pcError: `${audio} could not be opened. ${macTurnOn('Screen & System Audio Recording')}`,
      micError: `${AUDIO_CHECK_WORDS.micError} ${macTurnOn('Microphone')}`,
    }),
  };
}

export interface AudioCheckViewProps {
  state: AudioTestState;
  /** The screen's microphone switch. Off: the test covers PC audio only and the list is not shown. */
  microphone: boolean;
  /** The microphone saved in the settings. */
  savedMic: SavedMicrophone | null;
  /** Every microphone Windows has now, with or without a test running. */
  choices: SavedMicrophone[];
  /** Greys the button, for a moment in which a test must not start (a meeting is being started). */
  disabled?: boolean;
  onToggle: () => void;
  /** A microphone chosen from the list: its id and name, or null for Windows' default. */
  onPickDevice: (choice: SavedMicrophone | null) => void;
}

const DEFAULT_VALUE = '';

/** The three blocks of the level meter. It carries no information a screen reader needs: the tick and its sentence say what was heard. */
function LevelMeter({ level, testId }: { level: number; testId: string }): React.JSX.Element {
  return (
    <span className="audio-check__meter" data-testid={testId} data-level={level} aria-hidden="true">
      {[1, 2, 3].map((n) => (
        <span key={n} className={`audio-check__block${level >= n ? ' is-lit' : ''}`} />
      ))}
    </span>
  );
}

function SourceRow(p: {
  words: AudioCheckWords;
  name: TestSource;
  source: SourceState;
  heard: string;
  error: string;
  instruction: string;
  control?: { id: string; node: React.ReactNode };
}): React.JSX.Element {
  const label = p.name === 'pc' ? p.words.pc : p.words.mic;
  return (
    <li className="audio-check__row" data-testid={`audio-check-${p.name}`} data-status={p.source.status}>
      {p.control ? (
        <label className="audio-check__label body-s" htmlFor={p.control.id}>
          {label}
        </label>
      ) : (
        <span className="audio-check__label body-s">{label}</span>
      )}
      <span className="audio-check__control">{p.control?.node}</span>
      <LevelMeter level={p.source.level} testId={`audio-level-${p.name}`} />
      <span className="audio-check__result" role="status">
        {p.source.heard ? (
          <Success text={p.heard} testId={`audio-heard-${p.name}`} />
        ) : p.source.error ? null : (
          <span className="body-s hd-muted" data-testid={`audio-hint-${p.name}`}>
            {p.instruction}
          </span>
        )}
      </span>
      {p.source.error && (
        <p className="audio-check__error body-s hd-error" role="alert" data-testid={`audio-error-${p.name}`}>
          <Mark kind="cross" size={14} />
          <span>{p.error}</span>
        </p>
      )}
    </li>
  );
}

/** The block's states, drawn from plain props. */
export function AudioCheckView(p: AudioCheckViewProps): React.JSX.Element {
  const selectId = useId();
  const { state } = p;
  const words = audioCheckWords(rendererPlatform());
  const running = state.phase !== 'idle';
  // The list is every microphone the host has. A saved one that is not plugged in is not offered; the choice then reads the default.
  const current = state.micFellBack ? DEFAULT_VALUE : (p.savedMic?.id ?? DEFAULT_VALUE);
  const pcInstruction = state.pcChimeMissed ? words.pcAnySound : words.pcChime;
  return (
    <section className="audio-check" data-testid="audio-check" aria-labelledby={`${selectId}-h`}>
      <h2 id={`${selectId}-h`} className="label audio-check__heading">
        {words.heading}
      </h2>
      <ul className="audio-check__rows">
        {p.microphone && (
          <SourceRow
            words={words}
            name="mic"
            source={state.mic}
            heard={words.micHeard}
            error={words.micError}
            instruction={words.micInstruction}
            control={{
              id: selectId,
              node: (
                <select
                  id={selectId}
                  className="hd-field"
                  data-testid="audio-mic-list"
                  value={p.choices.some((o) => o.id === current) ? current : DEFAULT_VALUE}
                  onChange={(e) => {
                    const id = e.target.value;
                    p.onPickDevice(id === DEFAULT_VALUE ? null : (p.choices.find((o) => o.id === id) ?? null));
                  }}
                >
                  <option value={DEFAULT_VALUE}>{words.defaultMic}</option>
                  {p.choices.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
              ),
            }}
          />
        )}
        <SourceRow
          words={words}
          name="pc"
          source={state.pc}
          heard={words.pcHeard}
          error={words.pcError}
          instruction={pcInstruction}
        />
      </ul>
      <div className="audio-check__actions">
        <button
          type="button"
          className="hd-btn hd-btn--secondary"
          data-testid="audio-test-toggle"
          disabled={p.disabled && !running}
          onClick={p.onToggle}
        >
          {running ? words.stop : words.test}
        </button>
        {state.endedBy === 'timeout' && (
          <span className="body-s hd-muted" role="status" data-testid="audio-test-timeout">
            {words.timeout}
          </span>
        )}
      </div>
      {state.micFellBack && p.microphone && (
        <p className="body-s hd-muted" data-testid="audio-fell-back">
          {words.fellBack}
        </p>
      )}
      {state.refused && (
        <p className="audio-check__error body-s hd-error" role="alert" data-testid="audio-refused">
          <Mark kind="cross" size={14} />
          <span>{state.refused}</span>
        </p>
      )}
    </section>
  );
}

/** The check as a hook: one test for one screen. It ends the test when the screen goes away. `stop` is for a screen that must end the test first (Start meeting). */
export function useAudioCheck(api: () => AudioTestApi = () => window.howdunnit): {
  state: AudioTestState;
  start: (options: StartOptions) => void;
  stop: () => void;
} {
  const [state, setState] = useReducer((_: AudioTestState, next: AudioTestState) => next, undefined, initialAudioTest);
  const ref = useRef<AudioTest | null>(null);
  useEffect(() => {
    // Made here, not while drawing, so a run that is cleaned up is the only one that listened.
    const run = new AudioTest(api(), setState);
    ref.current = run;
    return () => {
      run.dispose();
      if (ref.current === run) ref.current = null;
    };
  }, []);
  // Stable, so an effect that lists one of them does not run again on every draw.
  const start = useCallback((options: StartOptions) => void ref.current?.start(options), []);
  const stop = useCallback(() => ref.current?.stop(), []);
  return { state, start, stop };
}

export type AudioCheckHandle = ReturnType<typeof useAudioCheck>;

/**
 * A microphone chosen from the list is saved at once as the setting meeting.micDevice, through the ordinary settings call, and a test that
 * runs starts again with that device. Nothing else is saved and nothing else is sent. Null is Windows' default.
 */
export function chooseMicrophone(
  choice: SavedMicrophone | null,
  o: {
    running: boolean;
    microphone: boolean;
    start: (options: StartOptions) => void;
    update: SettingsProps['update'];
  },
): void {
  if (o.running) o.start({ microphone: o.microphone, micDeviceId: choice?.id ?? null });
  void o.update({
    meeting: {
      micDevice: choice === null ? null : { id: choice.id.slice(0, 256), label: choice.label.slice(0, 256) },
    },
  });
}

/** The button: a test that runs is ended, otherwise one starts with the saved microphone (or Windows' default). */
export function toggleTest(o: {
  running: boolean;
  microphone: boolean;
  saved: SavedMicrophone | null;
  start: (options: StartOptions) => void;
  stop: () => void;
}): void {
  if (o.running) o.stop();
  else o.start({ microphone: o.microphone, micDeviceId: o.saved?.id ?? null });
}

/**
 * The block as the two screens use it: the before-you-start screen and Settings, Meetings. The parent owns the handle, so the before-you-start
 * screen can end the test when Start meeting is pressed. A microphone chosen from the list is saved as the setting meeting.micDevice at once, a test
 * that runs starts again with it, and nothing else is saved.
 */
export function AudioCheck({
  audio,
  settings,
  update,
  microphone,
  disabled,
}: {
  audio: AudioCheckHandle;
  settings: Settings;
  update: SettingsProps['update'];
  microphone: boolean;
  disabled?: boolean;
}): React.JSX.Element {
  const saved = settings.meeting.micDevice;
  const choices = useMicrophones();
  const { start, state } = audio;
  const running = state.phase !== 'idle';
  // The switch above the block decides whether the test also listens to the microphone: a running test starts again when it changes.
  const before = useRef(microphone);
  useEffect(() => {
    if (before.current !== microphone && running) start({ microphone, micDeviceId: saved?.id ?? null });
    before.current = microphone;
  }, [microphone]);
  return (
    <AudioCheckView
      state={state}
      microphone={microphone}
      savedMic={saved}
      choices={choices}
      disabled={disabled}
      onToggle={() => toggleTest({ running, microphone, saved, start, stop: audio.stop })}
      onPickDevice={(choice) => chooseMicrophone(choice, { running, microphone, start, update })}
    />
  );
}
