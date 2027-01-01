import { IPC } from '../../../shared/ipc-contract';
import type { AnswerQuestion, AskOutcome } from '../../../shared/types';
import { MAX_QUERY_CHARS, withoutSpeakerLabel } from '../../brain/meeting/transcript';
import { UserFacingError } from '../../ipc/user-facing-error';
import { cancelAnswer } from '../ask/answer-runner';
import type { askQuestion, AskPrepared } from '../ask/ask';
import type { streamAsk } from '../ask/ask-stream';
import { askTracker, type AskTarget, type AskTracker } from '../ask/ask-tracker';
import type { EarlyAnswer } from './early-answer';
import type { MeetingService } from './meeting';
import { ASK_REPLACED, MSG_NOTHING_HEARD } from './meeting-types';

/** The Ask that was started from a meeting, so its end can be told from a typed answer. */
let meetingAnswer: { target: AskTarget; requestId: number; ended: boolean } | null = null;

export const MSG_CHOOSE_PROJECT = 'Choose a project on Home first.';
export const MEETING_ENDED = 'The meeting ended before the answer finished.';

/**
 * A meeting ended (Stop, socket close, capture failure, overlay gone, quit): stop the answer if it is the one a
 * meeting Ask started and is still the current one. The provider gets no more of the heard turns after this. A typed answer is left alone, and an answer already finished stays on screen.
 */
export function endMeetingAnswer(
  deps: { tracker: Pick<AskTracker, 'isCurrentRequest'>; cancel: () => void } = {
    tracker: askTracker,
    cancel: cancelAnswer,
  },
): void {
  const mine = meetingAnswer;
  if (mine && deps.tracker.isCurrentRequest(mine.target, mine.requestId)) {
    mine.ended = true; // meetingAsk gives the window this reason instead of the generic failure
    deps.cancel();
  }
}

/** What the meeting pipeline reads of the meeting. Every method is required: an automatic answer's destination check cannot be missing. */
export type MeetingAskApi = Pick<
  MeetingService,
  | 'status'
  | 'askInput'
  | 'beginAsk'
  | 'projectId'
  | 'takeAutoInput'
  | 'autoDestinationHolds'
  | 'activeTopic'
  | 'topicSettled'
  | 'writeOutAsk'
  | 'noteAsked'
  | 'accountRun'
>;

export interface MeetingAskDeps {
  meeting: MeetingAskApi;
  activeProject(): string | null;
  stream: typeof streamAsk;
  ask: typeof askQuestion;
  /** Stops the answer this window already has running. Default: cancel it if the shared tracker has one for this window. */
  cancelRunning?(): void;
  /** The clock the meeting service times an Ask with (milliseconds). Default `performance.now()`, which is the service's own. */
  now?(): number;
}

/** How long an Ask waits for the topic tracker's update for the question's own turn. */
export const TOPIC_WAIT_MS = 150;

/** Waits for the tracker to finish what it is working on, for at most TOPIC_WAIT_MS; goes on regardless (also when it fails). */
async function waitForTopics(settled: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, TOPIC_WAIT_MS);
  });
  try {
    await Promise.race([settled.catch(() => undefined), limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** The Answer key's fallback search text: the last three heard turns without speaker labels, cut from the front to the query limit. */
function conversationQuery(heard: { query: string; heard: string[] }): string {
  const turns = heard.heard.slice(-3).map(withoutSpeakerLabel).join(' ');
  return (turns === '' ? heard.query : turns).slice(-MAX_QUERY_CHARS).toWellFormed();
}

/** Ask about what was just heard: the heard question is looked up, the heard turns are shown to the model as fenced speech. */
export async function meetingAsk(
  wc: AskTarget,
  requestId: number,
  deps: MeetingAskDeps,
  auto = false,
): Promise<AskOutcome> {
  // An automatic Ask can arrive moments after the question's last turn, before the tracker has used that turn. The clock
  // for "Ask to first token" starts here, so the wait is part of it. The order of the steps below is pinned by tests/main/services/meeting/meeting-lifecycle.test.ts.
  const startedAt = deps.now?.() ?? performance.now();
  let settled: Promise<void> | undefined;
  try {
    settled = deps.meeting.topicSettled();
  } catch {
    settled = undefined;
  }
  if (settled) await waitForTopics(settled);
  // The window has already dropped its previous answer for this request id; nothing may be left running where the user cannot see it.
  const stopRunning = (): void => {
    if (deps.cancelRunning) deps.cancelRunning();
    else if (askTracker.hasRequestFrom(wc)) cancelAnswer();
  };
  /** Nothing to answer now. An answer held since the early signal goes with it. */
  const superseded = (early?: EarlyAnswer): AskOutcome => {
    early?.cancel();
    stopRunning();
    return { kind: 'superseded' };
  };
  const refuse = (message: string): never => {
    stopRunning();
    throw new UserFacingError(message);
  };
  // An automatic answer asks for the question the service detected; everything after this line is the hotkey's own path.
  const heard: { query: string; heard: string[]; early?: EarlyAnswer } | null = auto
    ? deps.meeting.takeAutoInput()
    : deps.meeting.askInput();
  if (auto && !heard) {
    // A manual Ask took it, or the meeting ended: nothing to answer, and the window has already dropped its previous answer.
    return superseded();
  }
  if (!heard) {
    const state = deps.meeting.status().state;
    if (state === 'listening') {
      // Nothing to answer yet is not a failure: the reply says so with its own reason.
      stopRunning();
      return { kind: 'error', message: MSG_NOTHING_HEARD, reason: 'nothing-heard' };
    }
    return refuse(state === 'starting' ? 'Still connecting. Ask again in a moment.' : 'No meeting is running.');
  }
  // A heard question is answered from the meeting's own project, whatever is active now; only an API that gives none falls back to the active project.
  const projectId = deps.meeting.projectId() ?? deps.activeProject();
  if (!projectId) {
    if (!auto) return refuse(MSG_CHOOSE_PROJECT);
    return superseded(heard.early);
  }
  // The Answer key: the question is written out by one small call (at most ANSWER_KEY_CALL_MS), else the turn as it was heard is the question.
  // Every check that can refuse the press has run before this, so no speech leaves for a press that is refused.
  // Two texts: the lookup runs on `lookup`, the bar's card shows `shown`. They are the same unless the Answer key falls back on the turn as heard:
  // the lookup then carries the last three turns joined, and the card shows the last turn as it was heard.
  let lookup = heard.query;
  let shown = heard.query;
  let isWritten = auto; // the question of an automatic answer was written out by the question call that found it
  if (!auto) {
    const meetingId = deps.meeting.status().meetingId;
    const written = await deps.meeting.writeOutAsk();
    // The meeting may have ended, or another begun, while the call was out: nothing is answered then. Nor is anything answered when a later
    // press took this one's place: that press answers, and this one must not go on with the turn as heard.
    const now = deps.meeting.status();
    if (written === ASK_REPLACED || now.state !== 'listening' || now.meetingId !== meetingId) {
      return superseded();
    }
    // Without a written-out question the search text still carries the conversation: the last three turns without labels, the turn itself last.
    lookup = written ?? conversationQuery(heard);
    shown = written ?? heard.query;
    isWritten = written !== null;
  }
  // The destination was named by the agreement. Check it again now, as late as possible before anything is sent.
  // An answer held since the early signal is never shown once the destination is not the one agreed.
  if (auto && !deps.meeting.autoDestinationHolds()) return superseded(heard.early);
  // Heard questions only: the next question call is told which ones were answered, and a repeat of one is not answered by itself.
  const notAnswered = deps.meeting.noteAsked(lookup);
  let answered = false;
  const topic = deps.meeting.activeTopic();
  const timing = settled
    ? deps.meeting.beginAsk(auto ? 'auto' : 'manual', startedAt)
    : deps.meeting.beginAsk(auto ? 'auto' : 'manual');
  const mine = { target: wc, requestId, ended: false };
  meetingAnswer = mine;
  // The bar's page shows the question main took, on the answer card; it arrives before the answer's first event. A typed ask does not come here.
  if (!wc.isDestroyed()) wc.send(IPC.evAnswerQuestion, { requestId, question: shown } satisfies AnswerQuestion);
  try {
    const outcome = await deps.stream(
      wc,
      {
        projectId,
        question: lookup,
        shown,
        heard: heard.heard,
        ...(isWritten ? { written: true } : {}),
        requestId,
        ...(topic.ids.length > 0 ? { workingContext: topic.ids } : {}),
      },
      {
        tracker: askTracker,
        ask: (args) => {
          // What the lookup found for this answer; the service counts a gap from it when the answer finishes (not when it fails or is cancelled).
          let prepared: AskPrepared | null = null;
          const account = deps.meeting.accountRun();
          const wrapped: Parameters<typeof deps.ask>[0] = {
            ...args,
            ...(account ? { account } : {}),
            onPrepared: (p) => {
              prepared = p;
            },
            sink: {
              ...args.sink,
              delta: (text) => {
                timing.firstToken();
                args.sink.delta(text);
              },
              error: (message, reason, problem) => {
                // The bar shows nothing for a failed automatic answer, so the meeting is told of a cause the person can remove.
                if (auto && problem) timing.failed?.(problem);
                args.sink.error(message, reason);
              },
              done: (done) => {
                try {
                  timing.noteAnswer({
                    coverage: prepared?.coverage ?? null,
                    topicIds: prepared?.topicIds ?? [],
                    text: done.text,
                    notFound: done.notFound !== null,
                  });
                } catch {
                  // a missed count is not a failed answer
                }
                args.sink.done(done);
              },
            },
          };
          // An answer started at the early signal is the answer: its held words are given to the window now. One that said nothing (another answer replaced it) is asked afresh.
          const early = heard.early;
          if (!early) return deps.ask(wrapped);
          return early.attach(wrapped).then((said) => (said ? undefined : deps.ask(wrapped)));
        },
      },
    );
    answered = outcome.kind === 'done';
    // The reason stays, so a refusal clears the partial text whichever of this reply and the answer:error event arrives first.
    return mine.ended && outcome.kind === 'error'
      ? { kind: 'error', message: MEETING_ENDED, ...(outcome.reason ? { reason: outcome.reason } : {}) }
      : outcome;
  } finally {
    if (!answered) notAnswered(); // failed, stopped or replaced: asked again, it is answered
    if (meetingAnswer === mine) meetingAnswer = null;
  }
}
