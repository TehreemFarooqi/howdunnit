import { ROLE_MODELS } from './models';
import { buildDefaultProvider } from './providers';
import { defaultEndpoints } from './provider-endpoints';
import { DEEPGRAM } from './stt-providers';
import type { Settings } from './types';

export const DEFAULT_SETTINGS: Settings = {
  llm: {
    provider: buildDefaultProvider(),
    model: ROLE_MODELS.answer,
    maxTokens: 2000,
    endpoints: defaultEndpoints(),
  },
  stt: {
    provider: DEEPGRAM.id,
  },
  overlay: {
    opacity: 0.78,
    fontSize: 13,
  },
  hotkeys: {
    toggleVisibility: 'CommandOrControl+Shift+\\',
    askNow: 'CommandOrControl+Shift+Space',
  },
  transcript: {
    windowChars: 4000,
  },
  meeting: {
    // Listening to the user's own voice, answering on its own and hiding the bar from screen shares are each a choice the user makes.
    autoAnswer: false,
    microphone: false,
    micDevice: null,
    hideFromScreenShare: false,
  },
  projects: [],
  activeProjectId: null,
  setupDone: false,
  appearance: { theme: 'dark' },
};

/** Longest project-relative path a reference may carry: the reveal channel accepts no more, and main refuses more. */
export const MAX_REFERENCE_PATH_CHARS = 1024;

/** Abort an LLM stream if no event arrives for this long. */
export const LLM_STALL_TIMEOUT_MS = 15_000;
/** The wait for the first word from a server at an address the user gave: loading a model and reading the request can take over a minute there. */
export const LLM_ADDRESS_FIRST_WORD_MS = 120_000;

/** The Windows user model id of the app: the `appId` of the `build` section in package.json (a test keeps the two equal). The taskbar groups windows by it. */
export const APP_USER_MODEL_ID = 'dev.howdunnit.app';
/** The id of an unpackaged run. It must differ from the installed app's: Windows takes the taskbar icon of an id from the installed shortcut that carries it. */
export const DEV_APP_USER_MODEL_ID = 'dev.howdunnit.app.dev';

/** Refusals of `meeting:agree`; the one for a missing key is `noKeyMessage` in stt-providers.ts. Main throws them. No page compares one: any refusal makes the before-you-start screen read its words again. */
export const MSG_AGREE_RUNNING = 'A meeting is already running.';
export const MSG_SETTINGS_CHANGED = 'The settings changed. Read what is listed, then start again.';
/** A settings or key change was still being saved when Start meeting was pressed. */
export const MSG_SETTINGS_SAVING = 'Settings are still being saved. Press Start meeting again.';

/** How long the audio test's gate stays open in main, and the sentence of its one refusal. The page shows the sentence and reads `reason`, never the text. */
export const AUDIO_TEST_MS = 30_000;
export const MSG_AUDIO_TEST_MEETING = 'Audio can only be checked while no meeting is running.';
export const MSG_AUDIO_TEST_NO_REPLY = 'The audio check could not start.';
export const MSG_AUDIO_TEST_WINDOW = 'Audio can only be checked from the main window.';

/** The answer length limit when the Howdunnit account answers: set by the plan, not by the user's `llm.maxTokens` setting. */
export const HOSTED_ANSWER_MAX_TOKENS = 2000;
