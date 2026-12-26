import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AskView } from '../../../src/renderer/app/ask/AskView';
import {
  AnswerView,
  nextCopyFailure,
  SourcesView,
  StatusLine,
  StatusLive,
} from '../../../src/renderer/common/AnswerView';
import { AskBox } from '../../../src/renderer/common/AskBox';
import {
  initialAsk,
  STATUS_CUT_SHORT,
  STATUS_WORKING,
  type AskState,
  askReducer,
} from '../../../src/renderer/common/ask-state';
import type * as UseAsk from '../../../src/renderer/common/useAsk';
import { DEFAULT_SETTINGS } from '../../../src/shared/constants';
import { sourceLines } from '../../../src/renderer/common/sources';
import type { Reference, Settings } from '../../../src/shared/types';

// The box draws what useAsk gives it; a box with an answer being written has no way to be reached by a static render except through the hook.
const h = vi.hoisted(() => ({ working: false }));
vi.mock('../../../src/renderer/common/useAsk', async (importOriginal) => {
  const actual = await importOriginal<typeof UseAsk>();
  const { initialAsk: idle } = await import('../../../src/renderer/common/ask-state');
  const noop = (): void => undefined;
  return {
    ...actual,
    useAsk: () =>
      h.working
        ? {
            state: { ...idle, status: 'working' as const, projectId: 'p1' },
            ask: noop,
            askHeard: noop,
            askAuto: noop,
            blocked: true,
            cancel: noop,
            dismiss: noop,
            requestId: 1,
            asked: 'How are jobs claimed?',
          }
        : actual.useAsk(),
  };
});

const code: Reference = {
  kind: 'code',
  blockId: 'S1',
  path: 'src/queue.ts',
  startLine: 7,
  endLine: 13,
  date: '2026-10-01',
};
const note: Reference = {
  kind: 'note',
  blockId: 'S2',
  noteId: 'billing',
  title: 'Billing invoices',
  updatedAt: Date.UTC(2026, 10, 2, 9),
};
const history: Reference = {
  kind: 'history',
  blockId: 'S3',
  sessionId: 'd1',
  title: 'Use SQLite for the queue',
  date: '2026-01-10',
  excerpt: 'Decision: SQLite',
};
const done = (over: Partial<AskState> = {}): AskState => ({
  ...initialAsk,
  status: 'done',
  text: 'Jobs are claimed in src/queue.ts.',
  projectId: 'p1',
  ...over,
});
const view = (state: AskState, extra: Record<string, unknown> = {}): string =>
  renderToStaticMarkup(React.createElement(AnswerView, { state, ...extra }));
const textOf = (html: string, id: string): string =>
  new RegExp(`data-testid="${id}"[^>]*>([^<]*)<`).exec(html)?.[1] ?? '';

describe('AnswerView', () => {
  it('a second failed copy with the same words is a new showing, so it is announced again', () => {
    const first = nextCopyFailure(null, 'Copy failed: no clipboard');
    const second = nextCopyFailure(first, 'Copy failed: no clipboard');
    expect(second.text).toBe(first.text);
    expect(second.count).not.toBe(first.count);
    expect(nextCopyFailure(second, 'Copy failed: other').count).toBe(3);
  });
  it('keeps a visually hidden live region for Copied, so a screen reader hears it', () => {
    expect(view(done())).toMatch(/role="status" aria-live="polite"/);
  });
  it('Copy answer is a button with the same name for screen readers and as its tooltip', () => {
    const html = view(done());
    const tag = /<button[^>]*data-testid="copy-answer"[^>]*>/.exec(html)?.[0] ?? '';
    expect(tag).toContain('aria-label="Copy answer"');
    expect(tag).toContain('title="Copy answer"');
  });
  it('does not dress up "nothing was heard" as a failure', () => {
    const state = askReducer(
      { ...initialAsk, status: 'working', projectId: 'p1' },
      { type: 'error', message: 'Nothing has been heard yet.', reason: 'nothing-heard' },
    );
    const html = view(state);
    expect(html).toContain('Nothing has been heard yet.');
    expect(html).not.toContain('hd-error');
    // A failure still is one.
    const failed = askReducer({ ...initialAsk, status: 'working', projectId: 'p1' }, { type: 'error', message: 'No.' });
    expect(view(failed)).toContain('hd-error');
  });

  it('shows the working status while working with no text, and no answer text', () => {
    const html = view({ ...initialAsk, status: 'working', projectId: 'p1' });
    expect(html).not.toContain('answer-text');
    const status = renderToStaticMarkup(React.createElement(StatusLine, { status: 'working', notFound: null }));
    expect(status).toContain('data-testid="ask-status"');
    expect(status).toContain(STATUS_WORKING);
  });

  it('shows a finished answer with a plain file link and the copy answer action, and no time and no dollar figure', () => {
    const html = view(done({ references: [code] }));
    expect(html).not.toContain('data-testid="ask-status"');
    expect(html).not.toMatch(/\d+(\.\d+)?s\b/);
    expect(html).not.toContain('$');
    expect(html).toMatch(/<button[^>]*data-testid="reveal-reference"[^>]*>src\/queue\.ts<\/button>/);
    for (const id of ['answer-sources', 'source-file', 'reveal-reference', 'copy-answer', 'answer-text'])
      expect(html).toContain(`data-testid="${id}"`);
  });

  it('draws the sources list only when there are sources', () => {
    expect(view(done())).not.toContain('answer-sources');
    expect(view(done({ references: [code] }))).toContain('data-testid="answer-sources"');
  });

  it('lists the code files of a page the answer used, as files, and no page or history line', () => {
    const html = view(done({ references: [{ ...note, files: ['src/billing.ts'] }, history] }));
    expect(html).toContain('data-testid="source-file"');
    expect(html).toContain('src/billing.ts');
    expect(html).not.toContain('source-page');
    expect(html).not.toContain('source-history');
    expect(html).not.toContain('Billing invoices');
    expect(html).not.toContain('Use SQLite for the queue');
    expect(html).not.toContain('Decision: SQLite');
  });

  it('marks a question the project could not answer as not found, with how the question was understood', () => {
    const html = view(done({ text: '', notFound: 'what colour the kettle is' }));
    const notFound = renderToStaticMarkup(React.createElement(StatusLine, { status: 'done', notFound: 'x' }));
    expect(notFound).not.toMatch(/\d+(\.\d+)?s\b/);
    expect(notFound).toContain('data-testid="ask-status"');
    expect(renderToStaticMarkup(React.createElement(StatusLine, { status: 'done', notFound: null }))).toBe('');
    expect(textOf(html, 'ask-status')).not.toBe('');
    expect(html).toContain('data-testid="not-found"');
    expect(html).toContain('what colour the kettle is');
    expect(html).not.toContain('answer-text');
  });

  it('shows an error as an alert with its message', () => {
    const html = view({ ...initialAsk, status: 'error', error: 'The provider said no.', projectId: 'p1' });
    expect(html).toContain('data-testid="ask-error"');
    expect(html).toContain('role="alert"');
    expect(html).toContain('The provider said no.');
  });

  it('renders nothing when idle', () => {
    expect(view(initialAsk)).toBe('');
  });

  it('renders the question when given', () => {
    expect(view(done(), { question: 'Where do we claim jobs?' })).toContain('Where do we claim jobs?');
  });
});

describe('the status line sits inside the card', () => {
  it('has no live-region role of its own (the live region mirrors it)', () => {
    const html = view(done());
    expect(html).not.toContain('data-testid="ask-status"');
    const working = view({ ...initialAsk, status: 'working', projectId: 'p1' });
    expect(/data-testid="ask-status"[^>]*role=|role="status"[^>]*data-testid="ask-status"/.test(working)).toBe(false);
  });
  it('a finished found answer has none', () => {
    expect(view(done({ references: [code] }), { question: 'q' })).not.toContain('data-testid="ask-status"');
  });
  it('appears exactly once in a working or not-found answer', () => {
    for (const st of [
      { ...initialAsk, status: 'working' as const, projectId: 'p1' },
      done({ text: '', notFound: 'x' }),
    ]) {
      expect(view(st, { question: 'q' }).match(/data-testid="ask-status"/g)).toHaveLength(1);
    }
  });
  it('while working, the card shows the status and the question, with no answer text yet', () => {
    const html = view({ ...initialAsk, status: 'working', projectId: 'p1' }, { question: 'How does auth work?' });
    expect(html).toContain(STATUS_WORKING);
    expect(html).toContain('How does auth work?');
    expect(html).not.toContain('answer-text');
  });
  it('the live region mirrors each of the three status texts and never holds the answer', () => {
    const live = (status: 'idle' | 'working' | 'done', notFound: string | null): string =>
      renderToStaticMarkup(React.createElement(StatusLive, { status, notFound }));
    expect(live('working', null)).toContain(STATUS_WORKING);
    expect(live('done', null)).not.toMatch(/\d+(\.\d+)?s\b/);
    expect(live('done', 'x')).not.toMatch(/\d+(\.\d+)?s\b/);
    expect(live('done', 'x')).not.toBe(live('done', null));
    expect(live('idle', null)).toMatch(/role="status"[^>]*><\/div>/);
  });
});

describe('accessibility of the answer', () => {
  const longCode: Reference = { ...code, path: 'packages/billing/src/invoices/generation/monthly-invoice-runner.ts' };
  it('an idle ask box holds the empty polite status element', () => {
    const html = renderToStaticMarkup(React.createElement(AskBox, { projectId: 'p1' }));
    const live = /<div[^>]*data-testid="ask-status-live"[^>]*>/.exec(html)?.[0] ?? '';
    expect(live).toContain('role="status"');
    expect(live).toContain('aria-live="polite"');
    expect(html).toMatch(/data-testid="ask-status-live"[^>]*><\/div>/);
    expect(html).not.toContain('data-testid="ask-status"');
  });
  it('the ask box label points at the input', () => {
    const html = renderToStaticMarkup(React.createElement(AskBox, { projectId: 'p1' }));
    const id = /<label[^>]*for="([^"]+)"/.exec(html)?.[1];
    expect(id).toBeTruthy();
    expect(html).toContain(`id="${id}"`);
  });
  it('the answer card is a region labelled Answer', () => {
    const html = view(done());
    expect(html).toMatch(/<div[^>]*role="region"[^>]*aria-label="Answer"/);
  });
  it('a file link names the full path', () => {
    expect(view(done({ references: [code] }))).toContain('aria-label="Show src/queue.ts in folder"');
    expect(view(done({ references: [longCode] }))).toContain(
      'aria-label="Show packages/billing/src/invoices/generation/monthly-invoice-runner.ts in folder"',
    );
  });
  it('without a project a file is plain text, not a dead link', () => {
    const html = view(done({ projectId: null, references: [longCode] }));
    expect(html).toContain('packages/billing/src/invoices/generation/monthly-invoice-runner.ts');
    expect(html).not.toContain('reveal-reference');
  });
});

describe('the ask components keep their test ids', () => {
  const askBox = (): string =>
    renderToStaticMarkup(React.createElement(AskBox, { projectId: 'p1', idleHint: 'Ask in your own words.' }));
  const askView = (projects: number): string =>
    renderToStaticMarkup(
      React.createElement(AskView, {
        settings: {
          ...DEFAULT_SETTINGS,
          projects: Array.from({ length: projects }, (_, i) => ({
            id: `p${i}`,
            name: `project ${i}`,
            path: `C:/work/p${i}`,
          })),
          activeProjectId: projects > 0 ? 'p0' : null,
        } as Settings,
        onHome: () => undefined,
        statuses: {},
      }),
    );
  // Each state that shows some of the ids: the box idle and while an answer is written, an answer with a source of each kind, not found, and a failure.
  h.working = false;
  const idle = askBox();
  h.working = true;
  const writing = askBox();
  h.working = false;
  const markup = [
    idle,
    writing,
    view(done({ references: [code, note, history] })),
    view(done({ notFound: 'how jobs are claimed', text: '' })),
    view({ ...initialAsk, status: 'error', error: 'The provider said no.' }),
    askView(0),
    askView(2),
  ].join('\n');
  const ids = [
    'ask-input',
    'ask-cancel',
    'ask-submit',
    'ask-answer',
    'ask-status',
    'not-found',
    'answer-text',
    'copy-answer',
    'ask-error',
    'answer-sources',
    'source-file',
    'reveal-reference',
  ];
  it.each(ids)('has %s', (id) => {
    expect(markup).toContain(`data-testid="${id}"`);
  });
  it('the Ask view has its ids', () => {
    expect(askView(2)).toContain('data-testid="ask-project"');
    expect(askView(0)).toContain('data-testid="ask-hint"');
  });
});

describe('the sources list: label, list and the reveal error', () => {
  const lines = sourceLines([code], true);
  const list = (error: string | null): string =>
    renderToStaticMarkup(React.createElement(SourcesView, { lines, projectId: 'p1', error, onReveal: () => {} }));
  it('names the list by a label that exists', () => {
    const html = list(null);
    const id = /aria-labelledby="([^"]+)"/.exec(html)?.[1];
    expect(id).toBeTruthy();
    expect(html).toContain(`id="${id}"`);
  });
  it('shows an error line with an alert role only when there is an error', () => {
    expect(list(null)).not.toContain('source-error');
    const html = list('File not found');
    expect(html).toMatch(/<div role="alert"[^>]*data-testid="source-error"[^>]*>File not found<\/div>/);
  });
});

describe('an answer cut short', () => {
  it('says so in text under the answer, and keeps the answer and its Copy button', () => {
    const html = view(done({ cutShort: true }));
    expect(textOf(html, 'cut-short')).toBe(STATUS_CUT_SHORT);
    expect(html).toContain('data-testid="answer-text"');
    expect(html).toContain('data-testid="copy-answer"');
  });
  it('says nothing for a whole answer', () => {
    expect(view(done())).not.toContain('data-testid="cut-short"');
  });
  it('is announced through the polite status region, not by colour', () => {
    const live = renderToStaticMarkup(
      React.createElement(StatusLive, { status: 'done', notFound: null, cutShort: true }),
    );
    expect(live).toMatch(/role="status" aria-live="polite"/);
    expect(live).toContain(STATUS_CUT_SHORT);
  });
});
