// Channel names only. No imports on purpose: the sandboxed preload imports this file, and a
// preload may only require('electron'). Argument schemas live in ipc-contract.ts.

export const IPC = {
  // invoke (renderer → main)
  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  secretsSet: 'secrets:set',
  secretsStatus: 'secrets:status',
  providersList: 'providers:list',
  modelsList: 'models:list',
  providerVerify: 'provider:verify',
  appInfo: 'app:info',
  windowShowMain: 'window:show-main',
  overlayResize: 'overlay:resize',
  overlayCollapse: 'overlay:collapse',
  projectPick: 'project:pick',
  projectDisclosure: 'project:disclosure',
  projectPrepare: 'project:prepare',
  projectList: 'project:list',
  projectCatchUp: 'project:catch-up',
  projectIndexCancel: 'project:index-cancel',
  projectSetActive: 'project:set-active',
  projectRemove: 'project:remove',
  notesBuild: 'notes:build',
  notesStatus: 'notes:status',
  notesStop: 'notes:stop',
  referenceReveal: 'reference:reveal',
  answerCopy: 'answer:copy',
  askStart: 'ask:start',
  askCancel: 'ask:cancel',
  meetingStart: 'meeting:start',
  meetingStop: 'meeting:stop',
  meetingStatus: 'meeting:status',
  meetingAsk: 'meeting:ask',
  overlayAskInput: 'overlay:ask-input',
  meetingDisclosure: 'meeting:disclosure',
  meetingAgree: 'meeting:agree',
  meetingCaptureFailed: 'meeting:capture-failed',
  meetingSetSource: 'meeting:set-source',
  audioTest: 'meeting:audio-test',
  audioTestReport: 'meeting:audio-test-report',
  // The Howdunnit account (Store build only): see src/main/ipc/account.ts.
  accountStatus: 'account:status',
  accountSignIn: 'account:sign-in',
  accountPasteCode: 'account:paste-code',
  accountSignOut: 'account:sign-out',
  accountOpenWeb: 'account:open-web',
  // A thumb on a finished answer (Store build only): see src/main/ipc/feedback.ts.
  answerFeedback: 'answer:feedback',
  // Updates of the paid Mac app (T40): see src/main/ipc/updates.ts.
  updateStatus: 'update:status',
  updateRestart: 'update:restart',

  // send (renderer → main, no reply)
  sendMeetingAudio: 'meeting:audio',

  // events (main → renderer)
  evAnswerDelta: 'answer:delta',
  evAnswerDone: 'answer:done',
  evAnswerError: 'answer:error',
  evForceAnswer: 'hotkey:force-answer',
  evToggleCollapse: 'hotkey:toggle-collapse',
  evAutoAnswer: 'meeting:auto-answer',
  evAutoPaused: 'meeting:auto-paused',
  evSettingsChanged: 'settings:changed',
  evProjectProgress: 'project:progress',
  evAnswerReference: 'answer:reference',
  evMeetingState: 'meeting:state',
  evMeetingTranscript: 'meeting:transcript',
  evShowView: 'window:show-view',
  evMeetingEnded: 'meeting:ended',
  evAudioTestStatus: 'meeting:audio-test-status',
  evAnswerQuestion: 'answer:question',
  evAccountChanged: 'account:changed',
  evUpdateChanged: 'update:changed',
} as const;

export type IpcChannel = (typeof IPC)[keyof typeof IPC];
