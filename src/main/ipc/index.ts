import { registerAppIpc } from './app';
import { registerAskIpc, type AskMeetingContext } from './ask';
import { getMeeting } from '../services/registry';
import { barExists, overlayWebContentsId } from '../windows/overlay-id';
import { mainWindowId } from '../windows/main-window';
import { defaultSenderPolicy, setSenderPolicy, setWindowIds } from './handle';
import { registerAccountIpc, realAccountDeps } from './account';
import { registerFeedbackIpc } from './feedback';
import { registerUpdateIpc } from './updates';
import type { MacUpdates } from '../services/updates/mac-updates';
import { registerAudioTestIpc } from './audio-test';
import type { AccountService } from '../services/account/account-service';
import { accountAvailable } from '../../shared/flavour';
import { audioTestWindowId } from '../windows/audio-test-window';
import { registerMeetingIpc } from './meeting';
import { registerNotesIpc } from './notes';
import { registerProjectIpc } from './project';
import { registerProviderIpc } from './providers';
import { registerReferenceIpc } from './reference';
import { registerSecretsIpc } from './secrets';
import { registerSettingsIpc } from './settings';
import { watchSettingsBroadcast } from './settings-broadcast';
import { registerWindowIpc } from './windows';
import { isMeetingActive } from '../../shared/meeting-state';

/** A meeting is starting or listening, or a bar exists (the same test `meeting:agree` refuses on). */
export const meetingActive = (): boolean => isMeetingActive(getMeeting().status().state, barExists());

/** What a typed question reads about the meeting: the bar's window, the meeting's state and its project. */
const meetingForAsk = (): AskMeetingContext => {
  const m = getMeeting();
  return {
    overlayId: overlayWebContentsId(),
    state: m.status().state,
    projectId: m.projectId(),
    typedQuestion: (senderId) => m.typedQuestion(senderId),
  };
};

/** `account` and `updates`: the Store build's own services, or null (the GitHub build has neither, and registers none of their channels). */
export function registerIpc(account: AccountService | null = null, updates: MacUpdates | null = null): void {
  const policy = defaultSenderPolicy();
  setSenderPolicy(policy);
  // Which window a call came from is decided against the windows that exist when it arrives, so each is read through a function.
  setWindowIds({ main: mainWindowId, bar: overlayWebContentsId, test: audioTestWindowId });
  watchSettingsBroadcast(policy);
  registerSettingsIpc(meetingActive);
  registerSecretsIpc(meetingActive);
  if (account && accountAvailable()) {
    registerAccountIpc(realAccountDeps(account, meetingActive));
    registerFeedbackIpc();
  }
  if (updates && accountAvailable()) registerUpdateIpc(updates);
  registerProviderIpc();
  registerWindowIpc();
  registerProjectIpc(barExists);
  registerNotesIpc();
  registerReferenceIpc();
  registerAskIpc(meetingForAsk);
  registerMeetingIpc();
  registerAudioTestIpc();
  registerAppIpc();
}
