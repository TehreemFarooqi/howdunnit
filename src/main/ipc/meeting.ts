import { INVOKE_ARGS, IPC, SEND_ARGS } from '../../shared/ipc-contract';
import { isMeetingRunning } from '../../shared/meeting-state';
import { noKeyMessage } from '../../shared/stt-providers';
import { PREPARE_FIRST } from '../services/project/consent-text';
import { askQuestion } from '../services/ask/ask';
import { streamAsk } from '../services/ask/ask-stream';
import type { MeetingService } from '../services/meeting/meeting';
import { MSG_SETTINGS_SAVING } from '../../shared/constants';
import { configWriteInFlight } from '../services/config/config-writes';
import {
  MSG_AGREE_RUNNING,
  MSG_SETTINGS_CHANGED,
  meetingDisclosure,
  meetingFingerprint,
} from '../services/meeting/meeting-agreement';
import { meetingAsk, type MeetingAskApi } from '../services/meeting/meeting-ask';
import { noteStartAsked, realAgreeDeps, type MeetingAgreeDeps } from '../services/meeting/meeting-wiring';
import { getMeeting, getNotes, serviceOverrides } from '../services/registry';
import { settings } from '../services/config/settings';
import { audioTest } from '../windows/audio-test';
import { setOverlayAskInput } from '../windows/overlay';
import { overlayWebContentsId } from '../windows/overlay-id';
import { handle, handleSend, noteSendDrop } from './handle';
import { UserFacingError } from './user-facing-error';

/** What the meeting channels call. */
export type MeetingApi = MeetingAskApi &
  Pick<MeetingService, 'start' | 'stop' | 'acceptAudio' | 'captureFailed' | 'setSource'>;

export function registerMeetingIpc(
  meeting: MeetingApi = getMeeting(),
  overlayId: () => number | null = overlayWebContentsId,
  agree: MeetingAgreeDeps = realAgreeDeps(getNotes, serviceOverrides()),
): void {
  /** The project's name as main holds it, or the one sentence for a project that is unknown, has not been read or has no project notes yet. */
  const readableProject = (projectId: string): string => {
    const project = agree.project(projectId);
    if (!project || !agree.usable(projectId)) throw new UserFacingError(PREPARE_FIRST);
    return project.name;
  };

  // The words and the agreement are for the main window only (the table in the contract; handle() refuses a bar or any other page before these run).
  handle(IPC.meetingDisclosure, INVOKE_ARGS[IPC.meetingDisclosure], (_event, projectId) => {
    return meetingDisclosure({ ...agree.live(), projectId, projectName: readableProject(projectId) });
  });
  handle(IPC.meetingAgree, INVOKE_ARGS[IPC.meetingAgree], (_event, projectId, fingerprint) => {
    // An agreement, even one that is refused, ends any audio test: the capture grant is for the bar from here on.
    audioTest().end('meeting');
    // A bar that already exists belongs to a meeting that is starting or running (or has only just ended and is closing).
    const state = meeting.status().state;
    if (isMeetingRunning(state) || overlayId() !== null) throw new UserFacingError(MSG_AGREE_RUNNING);
    // A settings or key change that began before this press could finish after it and change what the meeting uses (T26).
    // Refuse until it has finished; the fingerprint below is then checked against the settings as they are.
    if (configWriteInFlight()) throw new UserFacingError(MSG_SETTINGS_SAVING);
    readableProject(projectId);
    const live = agree.live();
    if (!live.hasKey) throw new UserFacingError(noKeyMessage(live.sttName));
    // No answers provider to answer with: the same sentence the screen showed. Nothing has been stored, switched or opened yet.
    if (live.blocked) throw new UserFacingError(live.blocked);
    // The note is built here from the settings as they are now, never from anything the page sent; the page sent only the project and the fingerprint.
    if (fingerprint !== meetingFingerprint({ ...live, projectId })) throw new UserFacingError(MSG_SETTINGS_CHANGED);
    // Everything that follows the active project follows this one; if it cannot be set nothing is stored and no bar is made.
    const before = agree.activeId();
    agree.setActive(projectId);
    agree.agreements.grant({
      projectId,
      microphone: live.microphone,
      autoAnswer: live.autoAnswer,
      hideFromScreenShare: live.hideFromScreenShare,
      destination: live.destination,
    });
    try {
      // The bar is made with the agreed value, never one read again later: the screen showed this one.
      agree.createBar({ hideFromScreenShare: live.hideFromScreenShare });
    } catch (err) {
      agree.agreements.clear(); // no bar, so no start can use the note
      try {
        agree.restoreActive(before); // and no meeting, so the project the user had stays the active one
      } catch {
        // the original failure is the one to report
      }
      throw err;
    }
  });
  // The PC's audio could not be captured: the meeting goes on without it and the bar is told through the status.
  handle(IPC.meetingCaptureFailed, INVOKE_ARGS[IPC.meetingCaptureFailed], (event) => {
    meeting.captureFailed(event.sender.id);
  });
  // The bar's two controls. The service checks the sender is the bar of the listening meeting and refuses the microphone unless the agreement had it;
  // a refusal changes nothing, and what the bar shows comes from the status main sends, never from this reply.
  handle(IPC.meetingSetSource, INVOKE_ARGS[IPC.meetingSetSource], (event, { source, on }) => {
    meeting.setSource(event.sender.id, source, on);
  });

  handle(IPC.meetingStart, INVOKE_ARGS[IPC.meetingStart], async (event) => {
    // Bar only (the table): the sender is the bar, and the service checks it again against the bar it knows.
    noteStartAsked();
    audioTest().end('meeting');
    const result = await meeting.start(event.sender.id);
    if (!result.ok) throw new UserFacingError(result.message);
    return { source: result.source, microphone: result.microphone, meetingId: result.meetingId };
  });
  // Stopping is always safe, so any of our pages may stop a meeting (the wrapper has checked the page). End on the bar also closes the
  // bar when stop did not: a meeting that has not started, or an error left from the meeting before, ends nothing, and the bar must not stay.
  handle(IPC.meetingStop, INVOKE_ARGS[IPC.meetingStop], (event) => {
    meeting.stop();
    const id = overlayId();
    if (id !== null && event.sender.id === id) agree.closeBar();
  });
  handle(IPC.meetingStatus, INVOKE_ARGS[IPC.meetingStatus], () => meeting.status());
  handle(IPC.meetingAsk, INVOKE_ARGS[IPC.meetingAsk], (event, requestId, auto) => {
    return meetingAsk(
      event.sender,
      requestId,
      {
        meeting,
        // The meeting's own project while one is on; the active project only when no meeting is (the question is then refused anyway).
        activeProject: () => meeting.projectId() ?? settings().get().activeProjectId,
        stream: streamAsk,
        ask: askQuestion,
      },
      auto === true,
    );
  });
  handle(IPC.overlayAskInput, INVOKE_ARGS[IPC.overlayAskInput], (_event, open) => {
    setOverlayAskInput(open);
  });

  handleSend(IPC.sendMeetingAudio, SEND_ARGS[IPC.sendMeetingAudio], (event, _format, frame, source) => {
    // Only the bar's frames get here: handle() drops another window's, counted as 'audience'.
    if (!meeting.acceptAudio(event.sender.id, frame, source)) noteSendDrop(IPC.sendMeetingAudio, 'refused');
  });
}
