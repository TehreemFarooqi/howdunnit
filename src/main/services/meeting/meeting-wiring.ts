import { startRun } from '../account/run-log';
import { randomUUID } from 'node:crypto';
import { LISTEN_UNREACHABLE_SENTENCE } from '../../../shared/account-reasons';
import { listensThroughAccount } from '../../../shared/account-listening';
import { IPC } from '../../../shared/ipc-contract';
import { isMeetingRunning } from '../../../shared/meeting-state';
import { DEEPGRAM } from '../../../shared/stt-providers';
import type { CaptureSource, MeetingEnded } from '../../../shared/types';
import { getMainWindow, hideMainWindow } from '../../windows/main-window';
import { closeBar, createBar, type BarWatch } from '../../windows/open-overlay';
import { getOverlay, setOverlayListening, setOverlayMeetingActive } from '../../windows/overlay';
import { overlayWebContentsId } from '../../windows/overlay-id';
import { createListenClient } from '../account/listen-client';
import { askQuestion, SEMANTIC_ASK_MS } from '../ask/ask';
import { askTracker } from '../ask/ask-tracker';
import { warmAnswerCache } from './cache-warm';
import { defaultWarmDeps } from './cache-warm-default';
import { addressIsThisPc, billedByOf, configuredEndpoint, remoteHost } from '../project/consent-text';
import { callContextForProject, topicSearchForProject } from './conversation-search';
import { startEarlyAnswer } from './early-answer';
import { answerDestination } from '../llm/destination';
import { getLlmProvider } from '../llm/registry';
import { openFailedMessage, type MeetingService, type MeetingDeps, type MeetingEnd } from './meeting';
import { MSG_NOT_STARTED, createAgreementStore, type AgreementStore, type LiveInputs } from './meeting-agreement';
import { endMeetingAnswer } from './meeting-ask';
import type { SilenceLimits } from './meeting-silence';
import type { NotesService } from '../notes/notes';
import { indexPathFor, readProject, setActiveProject } from '../project/projects';
import { askQuestionCall, defaultQuestionCallDeps } from './question-call';
import { getSecret } from '../config/secrets';
import { loadedEmbedder, warmSemantic } from '../notes/semantic';
import { lookups } from '../lookup/lookups';
import { settings } from '../config/settings';
import { accountListening } from '../stt/account-listening';
import { getSttProvider } from '../stt/registry';

function sendToOverlay(channel: string, payload: unknown): void {
  const win = getOverlay();
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

/** What a test build may put in place of the real thing (services/registry.ts hands it in). An unset field means the real thing. */
export interface MeetingOverrides {
  captureSource?: CaptureSource;
  sttProviderId?: string;
  silenceLimits?: SilenceLimits;
}

/** Answers use the account in the Store build, so meetings listen through it: Deepgram, paid by Howdunnit, no key of the user's. */
const listensNow = (): boolean => listensThroughAccount();

/** The speech provider: in account mode Deepgram (or the test build's fake); otherwise the one the settings name. */
const sttProviderNow = (o: MeetingOverrides) =>
  getSttProvider(o.sttProviderId ?? (listensNow() ? DEEPGRAM.id : settings().get().stt.provider));

/**
 * What the before-you-start screen and the agreement are written from, read from the settings as they are now: the three switches, the
 * transcription provider (the test build's one when it is given), the one provider answers go to, and whether a key is stored.
 */
function liveInputs(notes: () => Pick<NotesService, 'llmGap'>, o: MeetingOverrides): LiveInputs {
  const s = settings().get();
  const stt = sttProviderNow(o);
  let providerName: string;
  let cachesPrompt = false;
  try {
    const provider = getLlmProvider(s.llm.provider);
    providerName = provider.displayName;
    cachesPrompt = provider.capabilities.promptCaching;
  } catch {
    providerName = s.llm.provider; // an unknown provider id is shown as its id
  }
  return {
    answersHost: remoteHost(s.llm.provider, configuredEndpoint(s)),
    answersHere: addressIsThisPc(s.llm.provider, configuredEndpoint(s)),
    billedByHowdunnit: billedByOf(s.llm.provider),
    // The same conditions `warmAnswerCache` checks first: the provider caches prompts and a model is chosen.
    warmsCache: cachesPrompt && s.llm.model.trim() !== '',
    microphone: s.meeting.microphone,
    autoAnswer: s.meeting.autoAnswer,
    hideFromScreenShare: s.meeting.hideFromScreenShare,
    sttProviderId: stt.id,
    sttName: stt.name,
    providerName,
    destination: answerDestination(s.llm),
    hasKey: listensNow() || !stt.needsApiKey || getSecret(stt.id) !== null,
    blocked: notes().llmGap()?.sentence ?? null,
    platform: process.platform,
  };
}

/** The one note the main window's agreement leaves. Only `meeting:agree` grants it and only a start takes it. */
const agreements = createAgreementStore();

/** What the ends of a meeting do to windows. Real: making and closing the bar, and the main window's page. */
export interface MeetingWindows {
  /** Creates the bar (the overlay) with the agreed screen-share choice. */
  createBar(opts: { hideFromScreenShare: boolean }): void;
  /** Closes the bar if there is one. Called for every end and every failed start. */
  closeBar(): void;
  /** Sends an event to the main window's page only. */
  sendToMain(channel: string, payload: unknown): void;
}

export const realWindows = (): MeetingWindows => ({
  createBar,
  closeBar,
  sendToMain: (channel, payload) => {
    const win = getMainWindow();
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  },
});

/**
 * What the service reports when a meeting ends or a start fails. Every end goes to the main window, which reads the projects again and
 * shows the reason when there is one. The bar is asked to close either way, and a failure to tell the main window never keeps it open.
 */
export function meetingEndHook(w: Pick<MeetingWindows, 'closeBar' | 'sendToMain'>): (end: MeetingEnd) => void {
  return (end) => {
    try {
      w.sendToMain(IPC.evMeetingEnded, { message: end.message } satisfies MeetingEnded);
    } finally {
      w.closeBar();
    }
  };
}

/** The project's name and topic titles the question call is told, read once per meeting and dropped when it ends. */
const callContext = new Map<string, { projectName: string }>();

/**
 * What the registry gives the wiring: the other services as functions, so nothing here imports the registry.
 */
export interface MeetingShared {
  meeting(): Pick<MeetingService, 'activeTopic'>;
  notes(): Pick<NotesService, 'llmGap' | 'meetingEnded'>;
}

/** The meeting service's real dependencies. Nothing here touches Electron until a meeting is started. */
export function realMeetingDeps(
  shared: MeetingShared,
  o: MeetingOverrides = {},
  windows: MeetingWindows = realWindows(),
): MeetingDeps {
  return {
    overlayId: overlayWebContentsId,
    // Read at each start. In account mode each meeting gets its own number, and each stream it opens asks the account server for a pass.
    sttProvider: (meetingId = randomUUID()) => {
      const inner = sttProviderNow(o);
      return listensNow() ? accountListening(inner, createListenClient(), { meetingId }) : inner;
    },
    startRun: (projectId) => startRun('meeting', projectId),
    sttName: () => sttProviderNow(o).name,
    openFailedMessage: () => (listensNow() ? LISTEN_UNREACHABLE_SENTENCE : openFailedMessage(sttProviderNow(o).name)),
    hasKey: () => liveInputs(shared.notes, o).hasKey,
    // Nothing is bypassed for a test build: the end-to-end tests agree through meeting:agree like the screen does.
    takeAgreement: () => agreements.take(),
    // A meeting answers about the project its agreement named, so it starts only while that is still the active project; after that it keeps it.
    activeProject: () => settings().get().activeProjectId,
    // Every end and every failed start also drops any note left: a note never outlives the meeting it was for.
    onEnd: (end) => {
      agreements.clear();
      meetingEndHook(windows)(end);
    },
    captureSource: () => o.captureSource ?? 'loopback',
    ...(o.silenceLimits ? { silenceLimits: o.silenceLimits } : {}),
    windowChars: () => settings().get().transcript.windowChars,
    answering: () => askTracker.isBusy(),
    emitState: (s) => sendToOverlay(IPC.evMeetingState, s),
    emitTranscript: (t) => sendToOverlay(IPC.evMeetingTranscript, t),
    // The main window hides when the meeting is listening (never at starting, so a failed start leaves it on screen), before the
    // bar is made passive. It comes back when the bar closes (the rule in open-overlay.ts).
    onListening: hideMainWindow,
    setPassive: setOverlayListening,
    setMeetingActive: setOverlayMeetingActive,
    now: () => performance.now(),
    // The only meeting log line with a number in it. No speech, no key.
    recordLatency: (ms, trigger) => {
      if (trigger === 'auto') console.log(`[meeting] Ask to first token (auto): ${ms} ms`);
      else console.log(`[meeting] Ask to first token (manual): ${ms} ms`);
    },
    onEnded: () => {
      callContext.clear();
      endMeetingAnswer();
      lookups.endMeeting();
      // A preparation the meeting paused goes on.
      shared.notes().meetingEnded();
    },
    autoAnswer: () => settings().get().meeting.autoAnswer,
    // The question call goes out from main, to the answers provider, on its fast model; the service decides when. The project is
    // the meeting's own (the service passes it), never the active project as the settings have it now.
    questionCall: ({ projectId, ...request }, signal, account) => {
      let context = callContext.get(projectId);
      if (!context) {
        context = callContextForProject(projectId);
        callContext.set(projectId, context);
      }
      return askQuestionCall(defaultQuestionCallDeps(account), { ...context, ...request }, signal);
    },
    questionVector: (query, signal) =>
      lookups.questionVector(query, { embedder: loadedEmbedder(), ms: SEMANTIC_ASK_MS, signal }),
    topicSearch: (text, projectId) => topicSearchForProject(projectId, text),
    // Matching by meaning is an extra: load the local model and build the vectors of the notes in the background.
    warmTopics: (projectId) => {
      warmSemantic(projectId);
      void lookups.warm(indexPathFor(projectId), 'meeting');
    },
    // One request at meeting start loads the answers provider's prompt cache with the answer rules and the overview of the notes: no speech in it.
    warmCache: (projectId, signal, account) => warmAnswerCache(projectId, signal, defaultWarmDeps(account)),
    answerDestination: () => answerDestination(settings().get().llm),
    onAutoPaused: () => sendToOverlay(IPC.evAutoPaused, undefined),
    onAutoQuestion: () => sendToOverlay(IPC.evAutoAnswer, undefined),
    // An answer started at the speech service's early end-of-turn signal runs in main and is held there; the bar hears of it only when the turn
    // is confirmed. It is never started while another answer is being written: the runner has one answer in flight, and a new one would end it.
    startEarlyAnswer: ({ projectId, query, heard, account }) => {
      if (askTracker.isBusy()) return null;
      const workingContext = shared.meeting().activeTopic().ids;
      return startEarlyAnswer({
        run: (args) =>
          askQuestion({
            projectId,
            question: query,
            heard,
            written: true,
            ...(account ? { account } : {}),
            ...(workingContext.length > 0 ? { workingContext } : {}),
            ...args,
          }),
      });
    },
  };
}

/** How many times a bar's page has asked to start a meeting. A bar has started when this moved since it was made. */
let startsAsked = 0;

/** The bar's page asked to start a meeting. */
export function noteStartAsked(): void {
  startsAsked += 1;
}

/**
 * What the bar's 15 second limit asks of the meeting (see open-overlay.ts). A bar has started once its page asked to start, or a meeting
 * is starting or listening. A past end leaves the state at `error`, so the state alone cannot tell a new bar that never started.
 */
export function barWatchFor(meeting: () => Pick<MeetingService, 'status'>): BarWatch {
  return {
    mark: () => {
      const at = startsAsked;
      return () => {
        const state = meeting().status().state;
        return startsAsked !== at || isMeetingRunning(state);
      };
    },
    onNeverStarted: () =>
      realWindows().sendToMain(IPC.evMeetingEnded, { message: MSG_NOT_STARTED } satisfies MeetingEnded),
  };
}

/** The bar is gone (closed, crashed, navigated, or closed by an end): drop the note so a bar made later cannot use it, then end any meeting still on. */
export function overlayGoneFor(meeting: Pick<MeetingService, 'stop'>): void {
  agreements.clear();
  meeting.stop();
}

/** What the agreement needs from outside the service: the settings now, the project list, the note, and the bar. */
export interface MeetingAgreeDeps {
  live(): LiveInputs;
  /** The project's name when it is on the list and has been read (it has a current index); null otherwise. */
  project(id: string): { name: string } | null;
  /** The active project now (null when none is). */
  activeId(): string | null;
  /** Makes the project the active one, the way `project:set-active` does. Throws when it cannot. */
  setActive(id: string): void;
  /** Puts the active project back to what `activeId` said before the agreement (null: none), when the bar could not be made. */
  restoreActive(id: string | null): void;
  /** The project notes can be used (`notesInUse`): a meeting is offered only then. */
  usable(projectId: string): boolean;
  agreements: Pick<AgreementStore, 'grant' | 'clear'>;
  /** Makes the bar; `hideFromScreenShare` is the agreed value, set on the window before its first frame (T12). */
  createBar(opts: { hideFromScreenShare: boolean }): void;
  /** Closes the bar if there is one (the same call every end of a meeting makes; it is safe to repeat). */
  closeBar(): void;
}

export function realAgreeDeps(
  notes: () => Pick<NotesService, 'llmGap' | 'usable'>,
  o: MeetingOverrides = {},
): MeetingAgreeDeps {
  return {
    live: () => liveInputs(notes, o),
    project: readProject,
    activeId: () => settings().get().activeProjectId,
    setActive: setActiveProject,
    restoreActive: (id) => void settings().set({ activeProjectId: id }),
    usable: (id) => notes().usable(id),
    agreements,
    createBar: realWindows().createBar,
    closeBar: realWindows().closeBar,
  };
}
