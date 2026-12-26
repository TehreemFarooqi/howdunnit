import { createHash } from 'node:crypto';
import { MSG_AGREE_RUNNING, MSG_SETTINGS_CHANGED } from '../../../shared/constants';
import { computerWord } from '../../../shared/platform';
import type { MeetingDisclosure } from '../../../shared/types';
import { ACCOUNT_NAME } from '../project/consent-text';

// The agreement to listen. The before-you-start screen shows words written here, from the settings as they are now, and sends back
// only their fingerprint. Main then keeps a note that lasts 30 seconds and is used once; a meeting starts only with a fresh note.
// Pure: no Electron, no I/O. Keep the words in step with docs/privacy-and-consent.md.

export const AGREEMENT_TTL_MS = 30_000;

/** Sentences main writes for the agreement and for the ends of a meeting. A caller shows them as they are and never compares one as a string. */
// Two refusals of the agreement live in shared/constants.ts with the other sentences both sides know; the one for a missing key names the
// speech provider and is built in shared/stt-providers.ts (noKeyMessage). No page compares them: any refusal reloads the words.
export { MSG_AGREE_RUNNING, MSG_SETTINGS_CHANGED };
export const MSG_NOT_STARTED = "The meeting was not started. Start it again from the project's card.";
export const MSG_SPEECH_DISCONNECTED = 'The speech service disconnected, so the meeting ended.';

/** What the user agreed to: the three switches and the answer destination at that moment. */
export interface MeetingAgreement {
  /** The project the words were for. A meeting starts only while this is still the active project. */
  projectId: string;
  microphone: boolean;
  autoAnswer: boolean;
  /** Whether the bar is left out of screen capture: set on the window before its first frame and kept for its life (T12). */
  hideFromScreenShare: boolean;
  /** `answerDestination(llm)`: automatic answers hold only while the destination still equals this. */
  destination: string;
}

/** What is read from the settings now; the project comes with the call. */
export type LiveInputs = Omit<MeetingDisclosureInput, 'projectId' | 'projectName'>;

export interface MeetingDisclosureInput {
  /** The project the words and the agreement are for. */
  projectId: string;
  projectName: string;
  microphone: boolean;
  autoAnswer: boolean;
  hideFromScreenShare: boolean;
  sttProviderId: string;
  /** The speech provider's name for the sentence that says where the audio goes. */
  sttName: string;
  /** The answers provider's display name: it receives the question and the conversation. */
  providerName: string;
  /** The host the answers go to when it is not this PC (an address the user typed), or null for a hosted provider and an address on this PC (`remoteHost`). */
  answersHost: string | null;
  /** The answers go to an address on this PC (`addressIsThisPc`): the sheet says the provider runs here. False for a hosted provider and for another machine. */
  answersHere: boolean;
  /** The Howdunnit account is the answers provider, so the data goes through Howdunnit's server (`billedByOf`). Absent means false. */
  billedByHowdunnit?: boolean;
  /** The answers provider caches prompts and a model is set, so one request with the project notes goes out when listening starts (`warmAnswerCache`). */
  warmsCache: boolean;
  /** Names the computer in the audio row. Absent means Windows wording. */
  platform?: string;
  /** The answer destination (provider, address and model). */
  destination: string;
  hasKey: boolean;
  /** Main's sentence when no answers provider is usable (the one the project card's blocked line uses), or null/absent. Not part of the fingerprint. */
  blocked?: string | null;
}

/** What the agreement is bound to: the project, the three switches, the transcription provider and the answer destination. A short hash; no key goes in. */
export function meetingFingerprint(
  i: Pick<
    MeetingDisclosureInput,
    'projectId' | 'microphone' | 'autoAnswer' | 'hideFromScreenShare' | 'sttProviderId' | 'destination'
  >,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([i.projectId, i.microphone, i.autoAnswer, i.hideFromScreenShare, i.sttProviderId, i.destination]),
    )
    .digest('hex')
    .slice(0, 16);
}

/** The line under the map. */
export const MEETING_NOTE = 'Tell the people in the meeting that an assistant is listening.';

/**
 * Everything the before-you-start screen says about what listening sends, as a map of where each thing goes (the same shape as the prepare
 * sheet's "what is read and where it goes"), and the fingerprint the agreement must carry back. The microphone and automatic answers are
 * live switches during the meeting, so the map also says what each sends once switched on (T26, T29).
 */
export function meetingDisclosure(i: MeetingDisclosureInput): MeetingDisclosure {
  // The host is named when the answers leave this PC for an address the user typed, so the sentence never reads as local when it is not.
  const account = i.billedByHowdunnit === true;
  const name = account
    ? ACCOUNT_NAME
    : i.answersHost
      ? `${i.providerName} at ${i.answersHost}`
      : i.answersHere
        ? `${i.providerName} on this ${computerWord(i.platform ?? 'win32')}`
        : i.providerName;
  const audio = i.platform === 'darwin' ? 'Mac audio' : 'PC audio';
  const heard = i.microphone
    ? `Your ${audio} and your microphone, to transcribe them.`
    : `Your ${audio}, to transcribe it. Your microphone too, if you switch it on during the meeting.`;
  const map: MeetingDisclosure['map'] = [
    {
      label: account ? `Your audio, to ${ACCOUNT_NAME}` : `To ${i.sttName}`,
      text: heard,
    },
    {
      label: `To ${name}`,
      text:
        'Each question you ask, or that is answered for you, with the last part of the meeting, the overview of the project notes, and what fits the question: redacted lines of code and settings, passages of the notes and history excerpts.' +
        (i.warmsCache
          ? ' The overview of the project notes is also sent once when listening starts, before anyone speaks, to speed up the first answer.'
          : ''),
    },
  ];
  // Automatic answers are a live switch, so their row is always there: what is sent now, or what switching them on sends. What is judged
  // is each turn the others speak together with the turns before it from both sides, so your own words go too once your microphone is on.
  const judged =
    'What others say, as it is heard, to find questions, with the turns just before it. Your own words are among them when your microphone is on.';
  map.push({
    label: `Also to ${name}`,
    text: i.autoAnswer
      ? judged
      : `If you switch auto-answer on during the meeting: ${judged.charAt(0).toLowerCase()}${judged.slice(1)}`,
  });
  map.push({ label: 'Kept by Howdunnit', text: 'No meeting transcript or answers after the meeting ends.' });
  return {
    projectName: i.projectName,
    map,
    note: MEETING_NOTE,
    fingerprint: meetingFingerprint(i),
    microphone: i.microphone,
    autoAnswer: i.autoAnswer,
    hideFromScreenShare: i.hideFromScreenShare,
    needsKey: !i.hasKey,
    blocked: i.blocked ?? null,
  };
}

export interface AgreementStore {
  /** Replaces any earlier note. */
  grant(a: MeetingAgreement): void;
  /** The note if it is at most AGREEMENT_TTL_MS old. It is gone afterwards either way. */
  take(): MeetingAgreement | null;
  clear(): void;
}

export function createAgreementStore(now: () => number = Date.now): AgreementStore {
  let held: { note: MeetingAgreement; at: number } | null = null;
  return {
    grant: (a) => {
      held = {
        note: {
          projectId: a.projectId,
          microphone: a.microphone,
          autoAnswer: a.autoAnswer,
          hideFromScreenShare: a.hideFromScreenShare,
          destination: a.destination,
        },
        at: now(),
      };
    },
    take: () => {
      const mine = held;
      held = null;
      return mine && now() - mine.at <= AGREEMENT_TTL_MS ? mine.note : null;
    },
    clear: () => {
      held = null;
    },
  };
}
