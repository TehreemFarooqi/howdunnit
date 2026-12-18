// The zod argument schema for each invoke channel. Channel names live in ipc-channels.ts (the
// preload imports only that file, so it bundles no zod). Main's handle() imports from here so no
// handler can skip validation.
import { z } from 'zod';
import { settingsPatchSchema } from './settings-schema';
import { MAX_REFERENCE_PATH_CHARS } from './constants';
import { AUDIO_FORMAT, AUDIO_SOURCE_TAGS, SOURCE_NAMES, isAudioFrame } from './audio';
import { IPC } from './ipc-channels';
import { SECRET_IDS } from './secret-ids';
import { LOWER_UUID } from './account-listening';

export { IPC } from './ipc-channels';
export type { IpcChannel } from './ipc-channels';

/** Matches strings with no C0 control character and no DEL, except the code points in `allow`. Built from code points so no control character sits in the source. */
function noControl(allow: number[] = []): RegExp {
  const hex = (c: number): string => '\\x' + c.toString(16).padStart(2, '0');
  const banned = [...Array(32).keys(), 127].filter((c) => !allow.includes(c));
  return new RegExp('^[^' + banned.map(hex).join('') + ']*$');
}

/** Provider ids: letters, digits, underscore, dash. Never a path. */
const idSchema = z
  .string()
  .regex(/^[\w-]+$/)
  .max(64);
const requestIdSchema = z.number().int().positive().max(2147483647);

/** One PCM frame: a plain ArrayBuffer (not a view, not shared) of an even number of bytes, 2 to 6 400. The same check the service makes. */
export const audioFrameSchema = z.custom<ArrayBuffer>(isAudioFrame);

const levelSchema = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]).nullable();
/** One report of the audio test's window. Strict and bounded: a level per source, two error flags and whether the microphone fell back. */
export const audioTestReportSchema = z
  .object({
    mic: levelSchema,
    pc: levelSchema,
    micError: z.boolean(),
    pcError: z.boolean(),
    micFellBack: z.boolean().optional(),
  })
  .strict();

export const INVOKE_ARGS = {
  [IPC.settingsGet]: z.tuple([]),
  [IPC.settingsSet]: z.tuple([settingsPatchSchema]),
  [IPC.secretsSet]: z.tuple([z.enum(SECRET_IDS), z.string().max(4096)]),
  [IPC.secretsStatus]: z.tuple([]),
  [IPC.providersList]: z.tuple([]),
  [IPC.modelsList]: z.tuple([idSchema]),
  [IPC.providerVerify]: z.tuple([z.enum(['llm', 'stt']), idSchema]),
  [IPC.appInfo]: z.tuple([]),
  // The bar's menu: bring the main window back on Home. The bar only.
  [IPC.windowShowMain]: z.tuple([]),
  // The height the bar's page needs, in pixels; main clamps it. The bar only.
  [IPC.overlayResize]: z.tuple([z.number().int().min(1).max(4000)]),
  // The state the bar's page is in: true when it draws the tile, false when it draws the bar. Main sets the window's size to match. The bar only.
  [IPC.overlayCollapse]: z.tuple([z.boolean()]),
  [IPC.projectPick]: z.tuple([]),
  // Add a folder to the list and make it active: it reads nothing and sends nothing. Main window only.
  // The words of the prepare sheet, written in main. Main window only.
  [IPC.projectDisclosure]: z.tuple([idSchema]),
  // The agreement. The window sends a project id, the fingerprint the sheet showed (provider, model and endpoint, hashed in main),
  // never any text or a path. Main window only; refused when the fingerprint is no longer the current one.
  [IPC.projectPrepare]: z.tuple([
    z.strictObject({
      projectId: idSchema,
      fingerprint: z.string().regex(/^[0-9a-f]{16}$/),
    }),
  ]),
  [IPC.projectList]: z.tuple([]),
  // Re-read the project, then under the consent already given rewrite the stale and missing pages. Takes a project id only. Main window only.
  [IPC.projectCatchUp]: z.tuple([idSchema]),
  [IPC.projectIndexCancel]: z.tuple([idSchema]),
  [IPC.projectSetActive]: z.tuple([idSchema]),
  // Takes the project off the list and deletes its index and project notes from this PC. Main window only; the folder is never touched.
  [IPC.projectRemove]: z.tuple([idSchema]),
  // Project notes. The project notes are turned on by the prepare sheet's agreement (project:prepare), nowhere else; there is no switch to turn them off.
  [IPC.notesBuild]: z.tuple([idSchema]),
  [IPC.notesStatus]: z.tuple([idSchema]),
  // Stops the running build of a project and keeps the agreement and everything written. Main window only.
  [IPC.notesStop]: z.tuple([idSchema]),
  [IPC.referenceReveal]: z.tuple([idSchema, z.string().min(1).max(MAX_REFERENCE_PATH_CHARS)]),
  // An answer may span lines and be indented, so newline and tab are allowed; other control characters are not.
  [IPC.answerCopy]: z.tuple([
    z
      .string()
      .max(20000)
      .regex(noControl([9, 10])),
  ]),
  // The request id is chosen by the asking window and only means something together with that window.
  [IPC.askStart]: z.tuple([idSchema, z.string().trim().min(1).max(2000), requestIdSchema]),
  [IPC.askCancel]: z.tuple([requestIdSchema]),
  [IPC.meetingStart]: z.tuple([]),
  [IPC.meetingStop]: z.tuple([]),
  [IPC.meetingStatus]: z.tuple([]),
  // The optional flag asks for the detected question (answered automatically) instead of what was last heard.
  [IPC.meetingAsk]: z.tuple([requestIdSchema, z.boolean().optional()]),
  [IPC.overlayAskInput]: z.tuple([z.boolean()]),
  // The words of the before-you-start screen for one project, written in main from the settings as they are now. Main window only.
  [IPC.meetingDisclosure]: z.tuple([idSchema]),
  // The agreement to listen: the project's id and the fingerprint of the words the screen showed for it, never any text. Main window only.
  [IPC.meetingAgree]: z.tuple([idSchema, z.string().regex(/^[0-9a-f]{16}$/)]),
  // The bar's page could not capture the PC's audio. The bar only.
  [IPC.meetingCaptureFailed]: z.tuple([]),
  // Switch the PC's audio or the microphone off or on for the running meeting. Two fields, nothing else. The bar only.
  [IPC.meetingSetSource]: z.tuple([z.object({ source: z.enum(SOURCE_NAMES), on: z.boolean() }).strict()]),
  // Turn the audio test's gate on or off. One field, nothing else. The main window only.
  [IPC.audioTest]: z.tuple([
    z
      .object({
        on: z.boolean(),
        microphone: z.boolean(),
        micDeviceId: z.string().min(1).max(256).nullable().optional(),
      })
      .strict(),
  ]),
  // What the audio test's hidden window measured: a level of 0 to 3 per source (null: not opened), whether each source could not be opened, and the microphones Windows lists. The audio test's window only.
  [IPC.audioTestReport]: z.tuple([audioTestReportSchema]),
  // The Howdunnit account. Registered only in the Store build. Main window only; the four that change state are refused while a meeting runs (T26).
  [IPC.accountStatus]: z.tuple([]),
  // An optional intent: 'sign-up' asks the server's sign-in page to open on its create-account side.
  [IPC.accountSignIn]: z.union([z.tuple([]), z.tuple([z.object({ intent: z.enum(['sign-up', 'sign-in']) }).strict()])]),
  [IPC.accountPasteCode]: z.tuple([z.string().max(200)]),
  [IPC.accountSignOut]: z.tuple([]),
  // The project ids the confirmation listed, never anything else. Main compares them with the prepared projects as they are now.
  [IPC.accountUse]: z.tuple([z.object({ confirmedProjectIds: z.array(z.string().max(200)).max(500) }).strict()]),
  [IPC.accountHostedProjects]: z.tuple([]),
  // Plans and payment. The plans are read from the server; a checkout names a plan id and a period and nothing else, and main opens the page the server names (only on creem.io).
  [IPC.accountPlans]: z.tuple([]),
  [IPC.accountCheckout]: z.tuple([
    z.object({ plan: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), period: z.enum(['month', 'year']) }).strict(),
  ]),
  [IPC.accountBilling]: z.tuple([]),
  // A thumb on a finished answer: the id main gave the answer (`feedbackId` of its done payload) and the rating, never any text. Store build only.
  [IPC.answerFeedback]: z.tuple([z.string().regex(LOWER_UUID), z.enum(['up', 'down'])]),
} as const;

/** The invoke channels that exist only in the Store build. */
export const ACCOUNT_CHANNELS = [
  IPC.accountStatus,
  IPC.accountSignIn,
  IPC.accountPasteCode,
  IPC.accountSignOut,
  IPC.accountUse,
  IPC.accountHostedProjects,
  IPC.accountPlans,
  IPC.accountCheckout,
  IPC.accountBilling,
] as const;

/** The invoke channels that exist only in the Store build but are not the account's own: the main window and the bar may both call them. */
export const STORE_ONLY_CHANNELS = [IPC.answerFeedback] as const;

export type InvokeChannel = keyof typeof INVOKE_ARGS;

/** Fire-and-forget channels (ipcRenderer.send): argument schemas, registered only through handleSend(). */
export const SEND_ARGS = {
  // The source tag says whose voice the frame carries ('others' = PC audio, 'you' = microphone); nothing else is accepted.
  // The format tag is part of the contract: a frame in any other format is not audio this app sends.
  [IPC.sendMeetingAudio]: z.tuple([z.literal(AUDIO_FORMAT), audioFrameSchema, z.enum(AUDIO_SOURCE_TAGS)]),
} satisfies Record<string, z.ZodType<unknown[]>>;

export type SendChannel = keyof typeof SEND_ARGS;

/** Which window may call a channel: the main window, the meeting bar (the overlay), either of those two, or the audio test's hidden window (which may call one channel). */
export type Audience = 'main' | 'bar' | 'either' | 'test';

/**
 * The one table of who may call what. handle() and handleSend() enforce it after the trusted-frame check and before the arguments are
 * parsed, against the windows that exist when the call arrives. Its type is exhaustive: a channel added to INVOKE_ARGS or SEND_ARGS
 * without an audience here does not compile, and registering a channel that is not in it throws.
 */
export const CHANNEL_AUDIENCE: Record<InvokeChannel | SendChannel, Audience> = {
  [IPC.settingsGet]: 'either',
  // From the bar only the bar's own three settings are accepted (barSettingsPatchSchema); from the main window every setting a patch may hold.
  [IPC.settingsSet]: 'either',
  [IPC.secretsSet]: 'main',
  [IPC.secretsStatus]: 'main',
  [IPC.providersList]: 'main',
  [IPC.modelsList]: 'main',
  [IPC.providerVerify]: 'main',
  [IPC.appInfo]: 'main',
  [IPC.windowShowMain]: 'bar',
  [IPC.overlayResize]: 'bar',
  [IPC.overlayCollapse]: 'bar',
  [IPC.projectPick]: 'main',
  [IPC.projectDisclosure]: 'main',
  [IPC.projectPrepare]: 'main',
  [IPC.projectList]: 'main',
  [IPC.projectCatchUp]: 'main',
  [IPC.projectIndexCancel]: 'main',
  [IPC.projectSetActive]: 'main',
  [IPC.projectRemove]: 'main',
  [IPC.notesBuild]: 'main',
  [IPC.notesStatus]: 'main',
  [IPC.notesStop]: 'main',
  [IPC.referenceReveal]: 'either',
  [IPC.answerCopy]: 'either',
  [IPC.askStart]: 'either',
  [IPC.askCancel]: 'either',
  [IPC.meetingStart]: 'bar',
  // Stopping is always safe, so either window may stop a meeting.
  [IPC.meetingStop]: 'either',
  [IPC.meetingStatus]: 'either',
  [IPC.meetingAsk]: 'bar',
  [IPC.overlayAskInput]: 'bar',
  [IPC.meetingDisclosure]: 'main',
  [IPC.meetingAgree]: 'main',
  [IPC.meetingCaptureFailed]: 'bar',
  [IPC.meetingSetSource]: 'bar',
  [IPC.audioTest]: 'main',
  [IPC.audioTestReport]: 'test',
  [IPC.accountStatus]: 'main',
  [IPC.accountSignIn]: 'main',
  [IPC.accountPasteCode]: 'main',
  [IPC.accountSignOut]: 'main',
  [IPC.accountUse]: 'main',
  [IPC.accountHostedProjects]: 'main',
  [IPC.accountPlans]: 'main',
  [IPC.accountCheckout]: 'main',
  [IPC.accountBilling]: 'main',
  [IPC.answerFeedback]: 'either',
  [IPC.sendMeetingAudio]: 'bar',
};
