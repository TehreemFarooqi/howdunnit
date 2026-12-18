import type { FeedbackRating } from '../../shared/types';

/** The rating of one answer: what the server last confirmed, and the rating on its way now. */
export interface FeedbackState {
  confirmed: FeedbackRating | null;
  sending: FeedbackRating | null;
}

export const NO_FEEDBACK: FeedbackState = { confirmed: null, sending: null };

export type FeedbackAction =
  { type: 'send'; rating: FeedbackRating } | { type: 'sent'; rating: FeedbackRating } | { type: 'failed' };

export function feedbackReducer(s: FeedbackState, a: FeedbackAction): FeedbackState {
  switch (a.type) {
    case 'send':
      // One send at a time, and a click on the thumb already confirmed has nothing to say again.
      return s.sending !== null || s.confirmed === a.rating ? s : { ...s, sending: a.rating };
    case 'sent':
      return s.sending === a.rating ? { confirmed: a.rating, sending: null } : s;
    case 'failed':
      return s.sending === null ? s : { ...s, sending: null };
  }
}
