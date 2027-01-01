import type { MeetingState } from '../../shared/types';
import { isMeetingRunning } from '../../shared/meeting-state';
import { INVOKE_ARGS, IPC } from '../../shared/ipc-contract';
import { cancelAnswer } from '../services/ask/answer-runner';
import { streamAsk } from '../services/ask/ask-stream';
import { askTracker, type AskTarget, type AskTracker } from '../services/ask/ask-tracker';
import { handle } from './handle';

/** Stops the answer only if it is this window's current request: a stale stop or another window's stop does nothing. */
export function cancelAsk(
  wc: AskTarget,
  requestId: number,
  deps: { tracker: AskTracker; cancel: () => void } = { tracker: askTracker, cancel: cancelAnswer },
): void {
  if (deps.tracker.isCurrentRequest(wc, requestId)) deps.cancel();
}

/** What a typed question needs to know about the meeting: which window is the bar, whether a meeting is on, and the project it was agreed for. */
export interface AskMeetingContext {
  overlayId: number | null;
  state: MeetingState;
  projectId: string | null;
  /** A question was typed in this window: the meeting counts one from its bar as the person being there. */
  typedQuestion?(senderId: number): void;
}

const NO_MEETING = (): AskMeetingContext => ({ overlayId: null, state: 'idle', projectId: null });

/**
 * The project a typed question is about. From the bar while a meeting is starting or listening it is the meeting's own project,
 * whatever id the page sent (the active project can change in the middle of a meeting); from any other window it is the id sent.
 */
export function askProject(senderId: number, sent: string, ctx: AskMeetingContext): string {
  return isMeetingRunning(ctx.state) && ctx.overlayId !== null && senderId === ctx.overlayId && ctx.projectId !== null
    ? ctx.projectId
    : sent;
}

export function registerAskIpc(
  meeting: () => AskMeetingContext = NO_MEETING,
  stream: typeof streamAsk = streamAsk,
): void {
  // The answer streams to the window that asked, as events; this call resolves when the answer has ended.
  handle(IPC.askStart, INVOKE_ARGS[IPC.askStart], (event, projectId, question, requestId) => {
    const ctx = meeting();
    ctx.typedQuestion?.(event.sender.id);
    return stream(event.sender, {
      projectId: askProject(event.sender.id, projectId, ctx),
      question,
      requestId,
      inMeeting: isMeetingRunning(ctx.state),
    });
  });
  handle(IPC.askCancel, INVOKE_ARGS[IPC.askCancel], (event, requestId) => cancelAsk(event.sender, requestId));
}
