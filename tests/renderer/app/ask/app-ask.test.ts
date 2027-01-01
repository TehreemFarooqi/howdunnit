import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { chooseProject } from '../../../../src/renderer/app/ask/choose';
import { AskView } from '../../../../src/renderer/app/ask/AskView';
import { AskBox } from '../../../../src/renderer/common/AskBox';
import { DEFAULT_SETTINGS } from '../../../../src/shared/constants';
import type { NotesStatus, Settings } from '../../../../src/shared/types';

const entry = (id: string, name: string) => ({ id, name, path: `C:/work/${id}` }) as Settings['projects'][number];
const render = (over: Partial<Settings>): string =>
  renderToStaticMarkup(
    React.createElement(AskView, {
      settings: { ...DEFAULT_SETTINGS, ...over } as Settings,
      onHome: () => undefined,
      statuses: {},
    }),
  );

describe('AskView hidden', () => {
  const html = (visible: boolean): string =>
    renderToStaticMarkup(
      React.createElement(AskView, {
        settings: {
          ...DEFAULT_SETTINGS,
          projects: [entry('a', 'howdunnit billing sample')],
          activeProjectId: 'a',
        } as Settings,
        onHome: () => undefined,
        visible,
        statuses: {},
      }),
    );
  it('carries the hidden attribute when another view is current, and not when it is shown', () => {
    expect(html(false)).toMatch(/<section[^>]*data-testid="ask-view"[^>]*\shidden(=""|\s|>)/);
    expect(html(true)).not.toMatch(/<section[^>]*\shidden/);
  });
});

describe('AskView', () => {
  it('with no project says what to do and links to Home', () => {
    const html = render({ projects: [], activeProjectId: null });
    expect(html).toContain('data-testid="ask-hint"');
    expect(html).toContain('data-testid="ask-go-home"');
    expect(html).not.toContain('data-testid="ask-back-home"');
    expect(html).not.toContain('ask-input');
  });

  it('with one project shows its name, a way back, the bar and the empty sentence, but no select', () => {
    const html = render({ projects: [entry('a', 'howdunnit billing sample')], activeProjectId: 'a' });
    expect(html).toContain('howdunnit billing sample');
    expect(html).toContain('data-testid="ask-back-home"');
    expect(html).not.toContain('data-testid="ask-go-home"');
    expect(html).toContain('data-testid="ask-input"');
    expect(html).toContain('data-testid="ask-empty"');
    expect(html).not.toContain('data-testid="ask-project"');
    expect(html.match(/hd-btn--primary/g)).toHaveLength(1);
  });

  it('with several projects shows the project select', () => {
    const html = render({ projects: [entry('a', 'one'), entry('b', 'two')], activeProjectId: 'b' });
    expect(html).toContain('data-testid="ask-project"');
  });

  it('with one project and none active, that project is used and no hint or select is shown', () => {
    const html = render({ projects: [entry('a', 'howdunnit billing sample')], activeProjectId: null });
    expect(html).not.toContain('data-testid="ask-hint"');
    expect(html).not.toContain('data-testid="ask-project"');
    expect(html).not.toMatch(/data-testid="ask-input"[^>]*disabled/);
  });

  it("opened from a card, shows that card's project even while the settings still name another as active", () => {
    const projects = [entry('a', 'one'), entry('b', 'two')];
    const html = renderToStaticMarkup(
      React.createElement(AskView, {
        settings: { ...DEFAULT_SETTINGS, projects, activeProjectId: 'a' } as Settings,
        onHome: () => undefined,
        projectId: 'b',
        statuses: {},
      }),
    );
    expect(html).toMatch(/<option value="b" selected="">two<\/option>/);
    expect(html).not.toMatch(/<option value="a" selected/);
    expect(html).not.toContain('data-testid="ask-hint"');
    const plain = renderToStaticMarkup(
      React.createElement(AskView, {
        settings: { ...DEFAULT_SETTINGS, projects, activeProjectId: 'a' } as Settings,
        onHome: () => undefined,
        statuses: {},
      }),
    );
    expect(plain).toMatch(/<option value="a" selected="">one<\/option>/);
  });

  it('with several projects and none active, shows the select and a disabled input', () => {
    const html = render({ projects: [entry('a', 'one'), entry('b', 'two')], activeProjectId: null });
    expect(html).toContain('data-testid="ask-project"');
    expect(html).toContain('data-testid="ask-hint"');
    expect(html).toMatch(/disabled=""[^>]*data-testid="ask-input"|data-testid="ask-input"[^>]*disabled=""/);
  });
});

describe('chooseProject', () => {
  const ps = [entry('a', 'one'), entry('b', 'two')];
  it('picks the only project when none is active', () => {
    expect(chooseProject([ps[0]], null)).toEqual({ pick: 'a', showSelect: false });
    expect(chooseProject([ps[0]], 'gone')).toEqual({ pick: 'a', showSelect: false });
  });
  it('shows the select when there are several and none is active', () => {
    expect(chooseProject(ps, null)).toEqual({ pick: null, showSelect: true });
    expect(chooseProject(ps, 'gone')).toEqual({ pick: null, showSelect: true });
  });
  it('needs nothing when one is active', () => {
    expect(chooseProject([ps[0]], 'a')).toEqual({ pick: null, showSelect: false });
    expect(chooseProject(ps, 'b')).toEqual({ pick: null, showSelect: true });
  });
});

describe('AskView with no usable answers provider', () => {
  const one = { projects: [entry('a', 'howdunnit billing sample')], activeProjectId: 'a' };
  const noKey = (over: Partial<NotesStatus> = {}): NotesStatus => ({
    needsKey: true,
    needs: 'key',
    keyProvider: 'Anthropic (Claude)',
    consent: null,
    usable: false,
    staleNote: null,
    running: false,
    progress: null,
    last: null,
    notes: [],
    missing: 0,
    pendingHistory: 0,
    blocked: 'Add an API key for Anthropic (Claude) first.',
    ...over,
  });
  const withStatus = (statuses: Record<string, NotesStatus>, over: Partial<Settings> = one): string =>
    renderToStaticMarkup(
      React.createElement(AskView, {
        settings: { ...DEFAULT_SETTINGS, ...over } as Settings,
        onHome: () => undefined,
        onOpenSettings: () => undefined,
        statuses,
      }),
    );

  it('shows the same banner as Home with Open Settings, and disables the field and the button', () => {
    const html = withStatus({ a: noKey() });
    expect(html).toMatch(
      /<p[^>]*class="body-s hd-error home__key-text"[^>]*role="alert"[^>]*data-testid="ask-key-missing"[^>]*>[\s\S]*<span>[^<]*Anthropic \(Claude\)[^<]*<\/span>/,
    );
    expect(html).toMatch(
      /<button[^>]*class="hd-btn hd-btn--secondary hd-btn--sm"[^>]*data-testid="ask-open-settings"[^>]*>Open Settings<\/button>/,
    );
    expect(html).toMatch(
      /<input[^>]*data-testid="ask-input"[^>]*disabled=""|<input[^>]*disabled=""[^>]*data-testid="ask-input"/,
    );
    expect(html).toMatch(
      /<button[^>]*data-testid="ask-submit"[^>]*disabled=""|<button[^>]*disabled=""[^>]*data-testid="ask-submit"/,
    );
  });

  it('words a missing model as Home does', () => {
    const html = withStatus({ a: noKey({ needs: 'model', keyProvider: 'Ollama' }) });
    expect(html).toContain('Ollama');
    expect(html).not.toContain('API key');
  });

  it('shows nothing extra with a usable provider, or before the status has loaded', () => {
    for (const html of [withStatus({}), withStatus({ a: noKey({ needsKey: false, needs: null }) })]) {
      expect(html).not.toContain('ask-key-missing');
      expect(html).not.toContain('ask-open-settings');
      expect(html).not.toMatch(/<input[^>]*data-testid="ask-input"[^>]*disabled/);
    }
  });

  it('reads the status of the project it shows, not of another', () => {
    const two = { projects: [entry('a', 'one'), entry('b', 'two')], activeProjectId: 'b' };
    expect(withStatus({ a: noKey() }, two)).not.toContain('ask-key-missing');
    expect(withStatus({ b: noKey() }, two)).toContain('ask-key-missing');
  });
});

describe('a line under the question field', () => {
  const box = (props: { note?: string; describedBy?: string }): string =>
    renderToStaticMarkup(React.createElement(AskBox, { projectId: 'a', ...props }));
  const describedBy = (html: string): string[] =>
    /<input[^>]*aria-describedby="([^"]*)"/.exec(html)?.[1]?.split(' ') ?? [];
  const idOfLine = (html: string): string | undefined => /<p[^>]*\sid="([^"]*)"[^>]*>3 left</.exec(html)?.[1];

  it('describes the field, beside what described it before', () => {
    const alone = box({ note: '3 left' });
    expect(idOfLine(alone)).toBeDefined();
    expect(describedBy(alone)).toEqual([idOfLine(alone)]);
    const both = box({ note: '3 left', describedBy: 'why' });
    expect(describedBy(both)).toEqual(['why', idOfLine(both)]);
  });

  it('is not pointed at when there is none', () => {
    expect(describedBy(box({}))).toEqual([]);
    expect(describedBy(box({ describedBy: 'why' }))).toEqual(['why']);
  });
});
