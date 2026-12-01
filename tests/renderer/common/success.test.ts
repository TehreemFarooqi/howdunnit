import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NO_FLASH, Success, SuccessNote, flashReducer } from '../../../src/renderer/common/Success';
import { VerifyResultView } from '../../../src/renderer/app/fields/LlmSection';

describe('Success', () => {
  it('shows its sentence and carries the test id it is given', () => {
    const html = renderToStaticMarkup(React.createElement(Success, { text: 'Key saved', testId: 'saved' }));
    expect(html).toContain('>Key saved<');
    expect(html).toContain('data-testid="saved"');
  });
  it('the note is a live region that is empty without a sentence and holds the sentence when there is one', () => {
    expect(renderToStaticMarkup(React.createElement(SuccessNote, { text: null }))).toBe('<span role="status"></span>');
    const html = renderToStaticMarkup(React.createElement(SuccessNote, { text: 'Copied' }));
    expect(html).toMatch(/^<span role="status">/);
    expect(html).toContain('Copied');
  });
  it('a connection test is a polite live region that is empty before a result, and marks a success and a failure apart', () => {
    const empty = renderToStaticMarkup(React.createElement(VerifyResultView, { result: null }));
    expect(empty).toContain('role="status"');
    expect(empty).not.toContain('verify-result');
    const ok = renderToStaticMarkup(
      React.createElement(VerifyResultView, { result: { ok: true, message: 'claude-sonnet' } }),
    );
    expect(ok).toContain('data-ok="true"');
    expect(ok).toContain('claude-sonnet');
    const failed = renderToStaticMarkup(
      React.createElement(VerifyResultView, { result: { ok: false, message: 'No access to that model.' } }),
    );
    expect(failed).toContain('data-ok="false"');
    expect(failed).toContain('No access to that model.');
  });
});

describe('flashReducer', () => {
  it('shows a sentence and clears it when typing starts', () => {
    const shown = flashReducer(NO_FLASH, { type: 'show', text: 'Key saved' });
    expect(shown.text).toBe('Key saved');
    expect(flashReducer(shown, { type: 'clear' }).text).toBeNull();
  });
  it('a timer clears only the showing it was started for', () => {
    const first = flashReducer(NO_FLASH, { type: 'show', text: 'Copied' });
    const second = flashReducer(first, { type: 'show', text: 'Copied' });
    expect(flashReducer(second, { type: 'clear', id: first.id })).toBe(second);
    expect(flashReducer(second, { type: 'clear', id: second.id }).text).toBeNull();
  });
});
