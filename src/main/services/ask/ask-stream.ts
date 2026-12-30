import type { AnswerDone, AskOutcome } from '../../../shared/types';
import { IPC } from '../../../shared/ipc-contract';
import { failureText } from '../../failure-text';
import { cancelAnswer } from './answer-runner';
import { askQuestion } from './ask';
import { startRecording } from '../feedback/record';
import { askTracker, type AskTarget, type AskTracker } from './ask-tracker';

/** An answer that ended with no word of how: only a cancelled one does, and its window has dropped it. */
export const ASK_FAILED = 'The question was not answered. Ask it again.';

/**
 * Streams one answer to the window that asked. Every event carries this request's id, and nothing is sent once a
 * newer request has replaced this one. Resolves when the answer has ended, with how it ended, so the window gets a
 * deterministic end whichever of the reply and the event arrives first. Normally that is the terminal event it sent;
 * when `ask` returns without any terminal call (a user cancel; the window has already dropped the request) the reply
 * says error and no extra event is sent. A window that is destroyed while its request is current cancels the answer.
 */
export async function streamAsk(
  wc: AskTarget,
  o: {
    projectId: string;
    question: string;
    /** The question as the window shows it, when that differs from the lookup text (a meeting answer that fell back on the turn as heard). */
    shown?: string;
    heard?: string[];
    written?: boolean;
    workingContext?: string[];
    inMeeting?: boolean;
    requestId: number;
  },
  deps: {
    tracker: AskTracker;
    ask: typeof askQuestion;
    cancel?: () => void;
    /** Called as the answer starts with the question the card shows; returns what keeps the finished answer so it can be rated (Store build with the account only). */
    feedback?: (question: string) => (done: AnswerDone) => string | null;
  } = {
    tracker: askTracker,
    ask: askQuestion,
  },
): Promise<AskOutcome> {
  const { requestId, shown, ...question } = o;
  const token = deps.tracker.begin(wc, IPC.evAnswerError, (message) => ({ requestId, message }), requestId);
  const send = (channel: string, payload: Record<string, unknown>): void => {
    if (deps.tracker.isCurrent(token) && !wc.isDestroyed()) wc.send(channel, { requestId, ...payload });
  };
  const keep = (deps.feedback ?? startRecording)(shown ?? question.question);
  let outcome: AskOutcome | null = null;
  let stillCurrent: boolean;
  // A closed window can never show the answer, so stop spending on it (React cleanup does not run on unload).
  const onDestroyed = (): void => {
    if (deps.tracker.isCurrent(token)) (deps.cancel ?? cancelAnswer)();
  };
  wc.once?.('destroyed', onDestroyed);
  try {
    await deps.ask({
      ...question,
      sink: {
        delta: (text) => send(IPC.evAnswerDelta, { text }),
        reference: (reference) => send(IPC.evAnswerReference, { reference }),
        done: (answer) => {
          const feedbackId = keep(answer);
          const done = feedbackId ? { ...answer, feedbackId } : answer;
          outcome ??= { kind: 'done', done };
          send(IPC.evAnswerDone, { done });
        },
        error: (message, reason) => {
          outcome ??= { kind: 'error', message, ...(reason ? { reason } : {}) };
          send(IPC.evAnswerError, { message, ...(reason ? { reason } : {}) });
        },
      },
    });
  } catch (err) {
    // A throw after the answer already ended changes nothing; otherwise never the error's own text, which can hold paths or provider output.
    if (outcome === null) {
      const message = failureText('The question was not answered', err, 'ask');
      outcome = { kind: 'error', message };
      send(IPC.evAnswerError, { message });
    }
  } finally {
    wc.removeListener?.('destroyed', onDestroyed);
    stillCurrent = deps.tracker.isCurrent(token) && !wc.isDestroyed();
    deps.tracker.end(token);
  }
  if (!stillCurrent) return { kind: 'superseded' };
  return outcome ?? { kind: 'error', message: ASK_FAILED };
}
