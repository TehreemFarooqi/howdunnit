import { INVOKE_ARGS, IPC } from '../../shared/ipc-contract';
import { answerLog, type AnswerLog } from '../services/feedback/answer-log';
import { sendFeedback } from '../services/account/feedback-client';
import { handle } from './handle';
import { UserFacingError } from './user-facing-error';

/** What the window is told when it rates an answer main no longer holds (older than the last 50, or from before a restart). */
export const FEEDBACK_UNKNOWN = 'This answer can no longer be rated.';

export interface FeedbackIpcDeps {
  log: Pick<AnswerLog, 'get'>;
  send: typeof sendFeedback;
}

/**
 * `answer:feedback`, registered only in the Store build. The main window and the bar may both call it, and neither sends any text:
 * main looks the answer up by the id it gave it and sends the question and answer it recorded itself (T-feedback).
 */
export function registerFeedbackIpc(deps: FeedbackIpcDeps = { log: answerLog, send: sendFeedback }): void {
  handle(IPC.answerFeedback, INVOKE_ARGS[IPC.answerFeedback], async (_e, id, rating) => {
    const answer = deps.log.get(id);
    if (!answer) throw new UserFacingError(FEEDBACK_UNKNOWN);
    await deps.send(answer, rating);
  });
}
