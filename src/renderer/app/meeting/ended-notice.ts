// What the page holds about a meeting that ended with a reason, as a pure reducer. It lives in the shell (App), which lasts as long as the
// window, so an event that arrives while another view is showing is still on Home when the person gets there.

/** A meeting that ended with a reason, numbered by arrival so a start can tell a notice from before it from one that came after. */
export interface EndedNotice {
  message: string;
  n: number;
}

export interface EndedState {
  notice: EndedNotice | null;
  /** How many `meeting:ended` events with a message the page has seen. */
  count: number;
  /** The notice has been drawn once as an alert; after that it is plain text, so a screen reader does not hear it again on every return to Home. */
  announced: boolean;
}

export type EndedAction =
  | { type: 'event'; message: string | null }
  | { type: 'dismiss' }
  | { type: 'shown' }
  | { type: 'agreed'; nAtPress: number };

export const INITIAL_ENDED: EndedState = { notice: null, count: 0, announced: false };

/**
 * What Home shows after a start was accepted. The reply of `meeting:agree` and the event `meeting:ended` can reach the page in either
 * order, so a start clears only a notice that was already there when it was pressed (`nAtPress` is the count of events then).
 */
export function noticeAfterAgree(notice: EndedNotice | null, nAtPress: number): EndedNotice | null {
  return notice !== null && notice.n > nAtPress ? notice : null;
}

export function endedReducer(s: EndedState, a: EndedAction): EndedState {
  switch (a.type) {
    case 'event':
      if (a.message === null) return s;
      return { notice: { message: a.message, n: s.count + 1 }, count: s.count + 1, announced: false };
    case 'dismiss':
      return s.notice === null ? s : { ...s, notice: null, announced: false };
    case 'shown':
      return s.notice === null || s.announced ? s : { ...s, announced: true };
    case 'agreed': {
      const notice = noticeAfterAgree(s.notice, a.nAtPress);
      return notice === s.notice ? s : { ...s, notice, announced: false };
    }
  }
}
