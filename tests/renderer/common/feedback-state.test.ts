import { describe, expect, it } from 'vitest';
import { feedbackReducer, NO_FEEDBACK } from '../../../src/renderer/common/feedback-state';

describe('the rating of one answer', () => {
  it('starts with nothing chosen and nothing sent', () => {
    expect(NO_FEEDBACK).toEqual({ confirmed: null, sending: null });
  });

  it('a click starts a send of that rating; the chosen thumb shows pressed while it travels', () => {
    expect(feedbackReducer(NO_FEEDBACK, { type: 'send', rating: 'up' })).toEqual({ confirmed: null, sending: 'up' });
  });

  it('the server answering confirms it', () => {
    const s = feedbackReducer({ confirmed: null, sending: 'up' }, { type: 'sent', rating: 'up' });
    expect(s).toEqual({ confirmed: 'up', sending: null });
  });

  it('a failure shows nothing new: the thumb goes back to what the server last confirmed', () => {
    expect(feedbackReducer({ confirmed: null, sending: 'down' }, { type: 'failed' })).toEqual(NO_FEEDBACK);
    expect(feedbackReducer({ confirmed: 'up', sending: 'down' }, { type: 'failed' })).toEqual({
      confirmed: 'up',
      sending: null,
    });
  });

  it('a second click while one travels changes nothing', () => {
    const travelling = { confirmed: null, sending: 'up' as const };
    expect(feedbackReducer(travelling, { type: 'send', rating: 'down' })).toBe(travelling);
  });

  it('a click on the rating already confirmed sends nothing; the other thumb changes it', () => {
    const rated = { confirmed: 'up' as const, sending: null };
    expect(feedbackReducer(rated, { type: 'send', rating: 'up' })).toBe(rated);
    expect(feedbackReducer(rated, { type: 'send', rating: 'down' })).toEqual({ confirmed: 'up', sending: 'down' });
  });

  it('a reply that matches nothing in flight is dropped', () => {
    expect(feedbackReducer(NO_FEEDBACK, { type: 'sent', rating: 'up' })).toBe(NO_FEEDBACK);
  });
});
