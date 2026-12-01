import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AnswerView } from '../../../src/renderer/common/AnswerView';
import { initialAsk, type AskState } from '../../../src/renderer/common/ask-state';
import type { Reference } from '../../../src/shared/types';

const note: Reference = {
  kind: 'note',
  blockId: 'S2',
  noteId: 'billing',
  title: 'Billing invoices',
  updatedAt: Date.UTC(2026, 10, 2, 9),
};
const code: Reference = { kind: 'code', blockId: 'S3', path: 'src/a.ts', startLine: 1, endLine: 9, date: '2026-10-01' };
const state = (references: Reference[]): AskState => ({
  ...initialAsk,
  status: 'done',
  text: 'Invoices are made monthly.',
  references,
  projectId: 'p1',
});
const html = (references: Reference[]): string =>
  renderToStaticMarkup(React.createElement(AnswerView, { state: state(references) }));

describe('AnswerView sources: untrusted text', () => {
  it('shows a page only through its code files: no title, no history sub-list', () => {
    const out = html([{ ...note, history: [{ label: 'abc1234', date: '2026-10-01' }], files: ['src/bill.ts'] }]);
    expect(out).toContain('src/bill.ts');
    expect(out).not.toContain('Billing invoices');
    expect(out).not.toContain('abc1234');
  });

  it('escapes a model-written file path of a page', () => {
    const out = html([
      { ...note, files: ['src/<img src=x onerror=alert(1)>.ts'] },
      { ...code, path: 'src/<b>.ts' },
    ]);
    expect(out).not.toContain('<img');
    expect(out).toContain('src/&lt;b&gt;.ts');
    expect(out).not.toContain('<b>.ts');
  });

  it('shows one line for a file cited several times', () => {
    const out = html([code, { ...code, blockId: 'S5', startLine: 20, endLine: 30 }]);
    expect(out.match(/data-testid="source-file"/g)).toHaveLength(1);
    expect(out).not.toContain('1-9');
  });
});
