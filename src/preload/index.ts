import { contextBridge, ipcRenderer } from 'electron';
import { AUDIO_FORMAT, type AudioSourceTag } from '../shared/audio';
import { IPC } from '../shared/ipc-channels';
import type { PrepareOutcome } from '../shared/payments';
import type { WebPage } from '../shared/web-pages';
import type {
  AccountResult,
  AccountStatus,
  AccountSignInStarted,
  AnswerDone,
  FeedbackRating,
  AnswerErrorReason,
  AnswerEvent,
  AnswerQuestion,
  AudioTestReply,
  AudioTestReport,
  AudioTestStatus,
  AppInfo,
  AskOutcome,
  CatchUpResult,
  DeepPartial,
  IndexProgress,
  ListedProject,
  MeetingDisclosure,
  MeetingEnded,
  MeetingStartResult,
  MeetingStatus,
  MeetingTranscript,
  ModelInfo,
  NotesStatus,
  PrepareDisclosure,
  ProjectInfo,
  ProviderInfo,
  SttProviderInfo,
  UpdateRestartResult,
  UpdateStatus,
  Reference,
  Settings,
  VerifyResult,
} from '../shared/types';

/** Subscribes to a main → renderer event; the returned function removes the listener. */
function listen<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: unknown, payload: T): void => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const api = {
  /** The whole settings object in the main window; the bar's page gets only `BarSettings` (src/shared/bar-settings.ts), here, in the reply of settingsSet and in onSettingsChanged. */
  settingsGet: (): Promise<Settings> => ipcRenderer.invoke(IPC.settingsGet),
  settingsSet: (patch: DeepPartial<Settings>): Promise<Settings> => ipcRenderer.invoke(IPC.settingsSet, patch),

  secretsSet: (id: string, value: string): Promise<Record<string, boolean>> =>
    ipcRenderer.invoke(IPC.secretsSet, id, value),
  secretsStatus: (): Promise<Record<string, boolean>> => ipcRenderer.invoke(IPC.secretsStatus),

  providersList: (): Promise<{ llm: ProviderInfo[]; stt: SttProviderInfo[] }> => ipcRenderer.invoke(IPC.providersList),
  modelsList: (providerId: string): Promise<ModelInfo[]> => ipcRenderer.invoke(IPC.modelsList, providerId),
  providerVerify: (kind: 'llm' | 'stt', providerId: string): Promise<VerifyResult> =>
    ipcRenderer.invoke(IPC.providerVerify, kind, providerId),

  projectPick: (): Promise<ProjectInfo | null> => ipcRenderer.invoke(IPC.projectPick),
  projectDisclosure: (id: string): Promise<PrepareDisclosure> => ipcRenderer.invoke(IPC.projectDisclosure, id),
  projectPrepare: (req: { projectId: string; fingerprint: string }): Promise<PrepareOutcome> =>
    ipcRenderer.invoke(IPC.projectPrepare, req),
  projectList: (): Promise<ListedProject[]> => ipcRenderer.invoke(IPC.projectList),
  projectCatchUp: (id: string): Promise<CatchUpResult> => ipcRenderer.invoke(IPC.projectCatchUp, id),
  projectIndexCancel: (id: string): Promise<boolean> => ipcRenderer.invoke(IPC.projectIndexCancel, id),
  projectSetActive: (id: string): Promise<void> => ipcRenderer.invoke(IPC.projectSetActive, id),
  projectRemove: (id: string): Promise<void> => ipcRenderer.invoke(IPC.projectRemove, id),
  notesBuild: (projectId: string): Promise<void> => ipcRenderer.invoke(IPC.notesBuild, projectId),
  notesStatus: (projectId: string): Promise<NotesStatus> => ipcRenderer.invoke(IPC.notesStatus, projectId),
  notesStop: (projectId: string): Promise<NotesStatus> => ipcRenderer.invoke(IPC.notesStop, projectId),
  referenceReveal: (projectId: string, path: string): Promise<void> =>
    ipcRenderer.invoke(IPC.referenceReveal, projectId, path),
  answerCopy: (text: string): Promise<void> => ipcRenderer.invoke(IPC.answerCopy, text),
  /** Rate a finished answer by the `feedbackId` of its done payload (Store build only; the GitHub build registers no handler). */
  answerFeedback: (feedbackId: string, rating: FeedbackRating): Promise<void> =>
    ipcRenderer.invoke(IPC.answerFeedback, feedbackId, rating),
  askStart: (projectId: string, question: string, requestId: number): Promise<AskOutcome> =>
    ipcRenderer.invoke(IPC.askStart, projectId, question, requestId),
  askCancel: (requestId: number): Promise<void> => ipcRenderer.invoke(IPC.askCancel, requestId),

  meetingStart: (): Promise<MeetingStartResult> => ipcRenderer.invoke(IPC.meetingStart),
  meetingStop: (): Promise<void> => ipcRenderer.invoke(IPC.meetingStop),
  meetingStatus: (): Promise<MeetingStatus> => ipcRenderer.invoke(IPC.meetingStatus),
  meetingAsk: (requestId: number, auto?: boolean): Promise<AskOutcome> =>
    ipcRenderer.invoke(IPC.meetingAsk, requestId, ...(auto ? [true] : [])),
  overlayAskInput: (open: boolean): Promise<void> => ipcRenderer.invoke(IPC.overlayAskInput, open),
  /** The words of the before-you-start screen for one project, written by main. Main window only. */
  meetingDisclosure: (projectId: string): Promise<MeetingDisclosure> =>
    ipcRenderer.invoke(IPC.meetingDisclosure, projectId),
  /** The agreement to listen for one project: its id and the fingerprint of the words the screen showed. Resolves when the bar has been created. Main window only. */
  meetingAgree: (projectId: string, fingerprint: string): Promise<void> =>
    ipcRenderer.invoke(IPC.meetingAgree, projectId, fingerprint),
  /** The bar could not capture the PC's audio: main marks it unavailable and the meeting goes on. The bar only. */
  meetingCaptureFailed: (): Promise<void> => ipcRenderer.invoke(IPC.meetingCaptureFailed),
  /** Switch the PC's audio or the microphone off or on for the running meeting. Main keeps the flags; the microphone cannot be switched on unless the meeting agreed to it. The bar only. */
  meetingSetSource: (source: 'pc' | 'mic', on: boolean): Promise<void> =>
    ipcRenderer.invoke(IPC.meetingSetSource, { source, on }),
  /** Starts the audio test (a hidden window that listens for up to 30 seconds) or ends it. Start is refused while a meeting is starting or running. The main window only. */
  audioTest: (
    on: boolean,
    microphone = false,
    micDeviceId: string | null = null,
  ): Promise<AudioTestReply | undefined> => ipcRenderer.invoke(IPC.audioTest, { on, microphone, micDeviceId }),
  /** What the test's window measured, or that the test ended. The main window listens; it never receives audio. */
  onAudioTestStatus: (cb: (e: AudioTestStatus) => void) => listen(IPC.evAudioTestStatus, cb),
  /** The test window's report to main: levels, errors and device names. The audio test's window only. */
  audioTestReport: (report: AudioTestReport): Promise<void> => ipcRenderer.invoke(IPC.audioTestReport, report),
  /** One PCM frame (16 kHz mono signed 16-bit, 80 ms). Fire and forget; main drops anything that is not an overlay's audio frame. */
  sendMeetingAudio: (frame: ArrayBuffer, source: AudioSourceTag): void =>
    ipcRenderer.send(IPC.sendMeetingAudio, AUDIO_FORMAT, frame, source),

  /** Bring the main window back on Home. The bar only. */
  showMain: (): Promise<void> => ipcRenderer.invoke(IPC.windowShowMain),
  /** The height the bar's page needs, in pixels (1 to 4000); main clamps it to the bar's range. The bar only. */
  overlayResize: (height: number): Promise<void> => ipcRenderer.invoke(IPC.overlayResize, height),
  /** The page now draws the tile (true) or the bar (false); main sets the window's size to match. The bar only. */
  overlayCollapse: (collapsed: boolean): Promise<void> => ipcRenderer.invoke(IPC.overlayCollapse, collapsed),
  appInfo: (): Promise<AppInfo> => ipcRenderer.invoke(IPC.appInfo),
  /** The system the app is running on. Unknown systems are reported as Linux, the row that promises the least. */
  hostPlatform: (): string => {
    const platform = process.platform;
    return platform === 'win32' || platform === 'darwin' ? platform : 'linux';
  },

  /** The Howdunnit account (Store build only; the GitHub build registers none of these). Main window only. */
  accountStatus: (): Promise<AccountStatus> => ipcRenderer.invoke(IPC.accountStatus),
  accountSignIn: (intent?: 'sign-up' | 'sign-in'): Promise<AccountSignInStarted> =>
    intent ? ipcRenderer.invoke(IPC.accountSignIn, { intent }) : ipcRenderer.invoke(IPC.accountSignIn),
  accountPasteCode: (code: string): Promise<AccountResult> => ipcRenderer.invoke(IPC.accountPasteCode, code),
  accountSignOut: (): Promise<void> => ipcRenderer.invoke(IPC.accountSignOut),
  /** Opens the website's pricing or account page in the browser; main builds the address (Store build only). */
  accountOpenWeb: (page: WebPage): Promise<void> => ipcRenderer.invoke(IPC.accountOpenWeb, page),
  /** The account state changed (signed in or out, or a token the server no longer knows was cleared). Carries no payload: ask again. */
  onAccountChanged: (cb: () => void) => listen<void>(IPC.evAccountChanged, () => cb()),

  /** Updates of the paid Mac app (Store build only; the GitHub build registers neither). Main window only. */
  updateStatus: (): Promise<UpdateStatus> => ipcRenderer.invoke(IPC.updateStatus),
  /** Restart into the downloaded version; refused with a reason during a meeting or a preparation. */
  updateRestart: (): Promise<UpdateRestartResult> => ipcRenderer.invoke(IPC.updateRestart),
  /** The update state changed. Carries no payload: ask again. */
  onUpdateChanged: (cb: () => void) => listen<void>(IPC.evUpdateChanged, () => cb()),

  onAnswerDelta: (cb: (e: AnswerEvent<{ text: string }>) => void) => listen(IPC.evAnswerDelta, cb),
  onAnswerReference: (cb: (e: AnswerEvent<{ reference: Reference }>) => void) => listen(IPC.evAnswerReference, cb),
  onAnswerDone: (cb: (e: AnswerEvent<{ done: AnswerDone }>) => void) => listen(IPC.evAnswerDone, cb),
  onAnswerError: (cb: (e: AnswerEvent<{ message: string; reason?: AnswerErrorReason }>) => void) =>
    listen(IPC.evAnswerError, cb),
  onForceAnswer: (cb: () => void) => listen<void>(IPC.evForceAnswer, () => cb()),
  /** The collapse shortcut was pressed: the bar's page turns the bar into the tile or back. Carries no payload. */
  onToggleCollapse: (cb: () => void) => listen<void>(IPC.evToggleCollapse, () => cb()),
  /** A question was detected in the meeting: ask main for it (meetingAsk with the auto flag). Carries no text. */
  onAutoAnswer: (cb: () => void) => listen<void>(IPC.evAutoAnswer, () => cb()),
  /** Auto-answer was paused for the rest of the meeting because the AI provider changed. Carries no text. */
  onAutoPaused: (cb: () => void) => listen<void>(IPC.evAutoPaused, () => cb()),
  onSettingsChanged: (cb: (s: Settings) => void) => listen(IPC.evSettingsChanged, cb),
  /** Main asks the main window to show a view. The payload is validated by the page. */
  onShowView: (cb: (request: unknown) => void) => listen(IPC.evShowView, cb),
  onProjectProgress: (cb: (p: IndexProgress) => void) => listen(IPC.evProjectProgress, cb),
  onMeetingState: (cb: (s: MeetingStatus) => void) => listen(IPC.evMeetingState, cb),
  onMeetingTranscript: (cb: (t: MeetingTranscript) => void) => listen(IPC.evMeetingTranscript, cb),
  /** A meeting ended with a reason (main window only). A meeting the user ended sends nothing. */
  onMeetingEnded: (cb: (e: MeetingEnded) => void) => listen(IPC.evMeetingEnded, cb),
  /** The question main took from what was heard, sent to the bar before the answer to it starts. */
  onAnswerQuestion: (cb: (e: AnswerQuestion) => void) => listen(IPC.evAnswerQuestion, cb),
};

export type HowdunnitApi = typeof api;

contextBridge.exposeInMainWorld('howdunnit', api);
