import type { CaptureSource } from '../../../src/shared/types';
import type { ServiceOverrides } from '../../../src/main/services/registry';
import type { InstallDeps } from '../../../src/main/test-loader';
import { answerGate, fakeProvider, secondFakeProvider } from './fake-llm';
import { received } from './received';
import { FAKE_STT_ID, fakeSttProvider } from './fake-stt';
import { scriptedNotes } from './notes-scripted';

// The end-to-end test build. electron.vite.config.ts builds it to out/main/testing/install.js, which the installer leaves out. The loader
// (src/main/test-loader.ts) checks the gate, so nothing here does: it is reached only in an unpackaged run with HOWDUNNIT_E2E=1. It imports
// types only from the app, so the bundle holds none of the app's modules.

/** Chromium gets a fake audio device and a fake permission prompt: a test has no microphone and nobody to click. */
const MEDIA_SWITCHES = ['use-fake-device-for-media-stream', 'use-fake-ui-for-media-stream'];

/** `HOWDUNNIT_E2E_AUDIO` picks the audio: `synthetic` (a tone, the default), `silent`, or `loopback` (real system audio, for a check on a real PC). */
function captureSourceOf(audio: string | undefined): CaptureSource {
  return audio === 'loopback' || audio === 'silent' ? audio : 'synthetic';
}

/** The paid acceptance check must not let the SDK retry a call (a retry could bill twice). Anything but a whole number from 0 to 5 is ignored. */
function maxRetriesOf(raw: string | undefined): number | undefined {
  return raw !== undefined && /^[0-5]$/.test(raw) ? Number(raw) : undefined;
}

/** Shorter times for the pause after silence, in milliseconds. All three or none. */
function silenceLimitsOf(env: InstallDeps['env']): ServiceOverrides['silenceLimits'] {
  const { HOWDUNNIT_E2E_PAUSE_MS: pause, HOWDUNNIT_E2E_PAUSE_NO_MIC_MS: noMic, HOWDUNNIT_E2E_PAUSE_END_MS: end } = env;
  return pause && noMic && end
    ? { pauseAfterMs: Number(pause), pauseNoMicAfterMs: Number(noMic), endAfterMs: Number(end) }
    : undefined;
}

/** What a test reaches on the main process global when the answer gate is on. */
export interface E2EHandle {
  releaseAnswer(): void;
  releaseAll(): void;
  questionCalls(): number;
}

/** Registers the fakes and returns what the services use in place of the real thing (the loader hands it to `configureServices`). */
export function install({
  env,
  registerLlmProvider,
  registerSttProvider,
  appendSwitch,
}: InstallDeps): ServiceOverrides {
  const captureSource = captureSourceOf(env.HOWDUNNIT_E2E_AUDIO);
  // Real loopback must go through setDisplayMediaRequestHandler and the host audio stack, not Chromium's fake stream.
  if (captureSource !== 'loopback') {
    for (const name of MEDIA_SWITCHES) appendSwitch(name);
  }
  registerLlmProvider(fakeProvider);
  registerSttProvider(fakeSttProvider);
  if (env.HOWDUNNIT_E2E_SECOND_PROVIDER === '1') registerLlmProvider(secondFakeProvider);
  (globalThis as { __howdunnitReceived?: typeof received }).__howdunnitReceived = received;
  const overrides: ServiceOverrides = {
    sttProviderId: FAKE_STT_ID,
    captureSource,
  };
  const silenceLimits = silenceLimitsOf(env);
  if (silenceLimits) overrides.silenceLimits = silenceLimits;
  const folder = env.HOWDUNNIT_E2E_PICK_FOLDER;
  if (folder) overrides.pickFolder = () => folder;
  // The loader only reaches this file when the app is unpackaged and HOWDUNNIT_E2E=1, so the variable is not a user option.
  if (env.HOWDUNNIT_E2E_CURSOR_DIR) overrides.cursorDir = env.HOWDUNNIT_E2E_CURSOR_DIR;
  const maxRetries = maxRetriesOf(env.HOWDUNNIT_E2E_MAX_RETRIES);
  if (maxRetries !== undefined) overrides.maxRetries = maxRetries;
  if (env.HOWDUNNIT_E2E_NOTES === 'scripted') overrides.notes = scriptedNotes();
  // The account sign-in opens a page in the system browser; a test reads the address from the main process
  // (app.evaluate(() => globalThis.__howdunnitOpenedUrls)) and opens nothing. A test that sets __howdunnitBrowserOpening to a promise
  // holds the opening until it settles, as a browser that starts slowly does; a rejection is a browser that did not open.
  if (env.HOWDUNNIT_E2E_OPEN_EXTERNAL === 'capture') {
    const opened: string[] = [];
    (globalThis as { __howdunnitOpenedUrls?: string[] }).__howdunnitOpenedUrls = opened;
    overrides.openExternal = async (url) => {
      opened.push(url);
      await (globalThis as { __howdunnitBrowserOpening?: Promise<void> }).__howdunnitBrowserOpening;
    };
  }
  // With the gate on, a test reaches it from the main process: app.evaluate(() => globalThis.__howdunnitE2E.releaseAnswer()).
  answerGate.reset(env.HOWDUNNIT_E2E_ANSWER_GATE === '1');
  if (answerGate.enabled) {
    const e2e: E2EHandle = {
      releaseAnswer: () => answerGate.releaseAnswer(),
      releaseAll: () => answerGate.releaseAll(),
      questionCalls: () => answerGate.questionCalls,
    };
    (globalThis as { __howdunnitE2E?: E2EHandle }).__howdunnitE2E = e2e;
  }
  return overrides;
}
