import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AiNotice, AnswerView, FeedbackView } from '../../../src/renderer/common/AnswerView';
import { initialAsk, askReducer, type AskState } from '../../../src/renderer/common/ask-state';
import { NO_FEEDBACK, type FeedbackState } from '../../../src/renderer/common/feedback-state';

const h = vi.hoisted(() => ({ store: true }));
vi.mock('../../../src/shared/flavour', () => ({ FLAVOUR: 'store', accountAvailable: () => h.store }));

const ID = '0b6f8a7e-3c1d-4f5a-9e2b-7d4c1a2b3c4d';
const noop = (): void => undefined;
const view = (state: FeedbackState): string =>
  renderToStaticMarkup(React.createElement(FeedbackView, { state, onRate: noop }));
/** The opening tag of the button with this accessible name. */
const button = (html: string, name: string): string => {
  const m = new RegExp(`<button[^>]*aria-label="${name}"[^>]*>`).exec(html);
  if (!m) throw new Error(`no button named ${name}`);
  return m[0];
};

describe('the answer rating buttons', () => {
  it('are two buttons named Good answer and Bad answer, neither pressed to begin with, none disabled', () => {
    const html = view(NO_FEEDBACK);
    for (const name of ['Good answer', 'Bad answer']) {
      const b = button(html, name);
      expect(b).toContain('aria-pressed="false"');
      expect(b).not.toContain('aria-disabled="true"');
    }
  });

  it('show the chosen thumb as pressed while it travels, and disable both', () => {
    const html = view({ confirmed: null, sending: 'down' });
    expect(button(html, 'Bad answer')).toContain('aria-pressed="true"');
    expect(button(html, 'Good answer')).toContain('aria-pressed="false"');
    // aria-disabled, not disabled: a disabled button drops keyboard focus.
    for (const name of ['Bad answer', 'Good answer']) {
      expect(button(html, name)).toContain('aria-disabled="true"');
      expect(button(html, name)).not.toMatch(/\sdisabled/);
    }
    expect(html).not.toContain('Thanks, sent');
  });

  it('keep the chosen thumb pressed once sent, enabled again, and say Thanks, sent', () => {
    const html = view({ confirmed: 'up', sending: null });
    expect(button(html, 'Good answer')).toContain('aria-pressed="true"');
    expect(button(html, 'Bad answer')).toContain('aria-pressed="false"');
    expect(button(html, 'Bad answer')).not.toContain('aria-disabled="true"');
    expect(html).not.toContain('hd-mark'); // a plain check, not a filled box that reads as a checkbox
    expect(html).toMatch(/role="status"[^>]*>.*Thanks, sent/);
  });

  it('keep a status region mounted before anything is sent, so the thanks is announced', () => {
    expect(view(NO_FEEDBACK)).toMatch(/role="status"[^>]*><\/span>/);
  });
});

const done = (over: Partial<AskState> = {}): AskState => ({
  ...initialAsk,
  status: 'done',
  text: 'It is drained in the worker loop.',
  projectId: 'p1',
  ...over,
});
const answer = (state: AskState): string => renderToStaticMarkup(React.createElement(AnswerView, { state }));

describe('where the buttons appear', () => {
  it('under a finished answer that has a feedback id', () => {
    expect(answer(done({ feedbackId: ID }))).toContain('aria-label="Good answer"');
  });

  it('on a not-found answer too', () => {
    expect(answer(done({ feedbackId: ID, text: '', notFound: 'Who owns billing?' }))).toContain(
      'aria-label="Bad answer"',
    );
  });

  it('not without a feedback id (own keys, the GitHub build)', () => {
    expect(answer(done({ feedbackId: null }))).not.toContain('Good answer');
  });

  it('not while the answer is still being written, and not on a failed one', () => {
    expect(answer(done({ status: 'working', feedbackId: ID }))).not.toContain('Good answer');
    expect(answer(done({ status: 'error', error: 'failed', feedbackId: ID }))).not.toContain('Good answer');
  });

  it('the done event carries the id into the state, and a new answer starts without one', () => {
    const working = askReducer(initialAsk, { type: 'start', projectId: 'p1' });
    const finished = askReducer(working, {
      type: 'done',
      done: { usage: null, text: 'T', notFound: null, references: [], cutShort: false, feedbackId: ID },
    });
    expect(finished.feedbackId).toBe(ID);
    expect(askReducer(finished, { type: 'start', projectId: 'p1' }).feedbackId).toBeNull();
    const plain = askReducer(working, {
      type: 'done',
      done: { usage: null, text: 'T', notFound: null, references: [], cutShort: false },
    });
    expect(plain.feedbackId).toBeNull();
  });
});

describe('the AI notice', () => {
  const notice = (): string => renderToStaticMarkup(React.createElement(AiNotice));

  it('is one line in the Store build', () => {
    h.store = true;
    expect(notice()).toContain('Answers are written by AI and can be wrong.');
  });

  it('is absent in the GitHub build', () => {
    h.store = false;
    expect(notice()).toBe('');
    h.store = true;
  });
});
