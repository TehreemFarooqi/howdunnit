import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EmptyHome } from '../../../../src/renderer/app/home/EmptyHome';
import { HomeLoadError, HomeView, MeetingEndedNotice } from '../../../../src/renderer/app/home/Home';
import { ProgressRows } from '../../../../src/renderer/app/home/ProgressRows';
import { ProjectCard } from '../../../../src/renderer/app/home/ProjectCard';
import {
  IDLE_CARD_UI,
  ProjectCardView,
  type CardHandlers,
  type CardUi,
} from '../../../../src/renderer/app/home/ProjectCardView';
import {
  cardView,
  confirmReducer,
  escapeTarget,
  KEY_NEEDED_LINE,
  MODEL_NEEDED_LINE,
  stopButton,
} from '../../../../src/renderer/app/home/project-card';
import { TYPICAL_PREPARE_MINUTES, rangeText } from '../../../../src/shared/estimate';
import type {
  BuildStageRow,
  CatchUpResult,
  IndexProgress,
  NotesStatus,
  ProjectInfo,
} from '../../../../src/shared/types';
import { homeProject, notesStatus } from '../../../helpers/home-fixtures';

const noop = (): void => undefined;

const project = homeProject;
const status = notesStatus;

const home = (
  projects: ProjectInfo[],
  notes: Record<string, NotesStatus>,
  extra: { connectError?: string | null } = {},
): string =>
  renderToStaticMarkup(
    React.createElement(HomeView, {
      projects,
      notes,
      progress: null,
      connecting: false,
      connectError: extra.connectError ?? null,
      onConnect: noop,
      onChanged: noop,
      onAsk: noop,
      onPrepare: noop,
    }),
  );

const NO_HANDLERS: CardHandlers = {
  toggleMenu: noop,
  showCoverage: noop,
  askRemove: noop,
  confirmYes: noop,
  confirmNo: noop,
  fix: noop,
  stop: noop,
  focusIn: noop,
  focusOut: noop,
  ask: noop,
  startMeeting: noop,
  keyDown: noop,
};
const card = (
  p: ProjectInfo,
  n: NotesStatus | null,
  extra: Partial<CardUi> & { progress?: IndexProgress | null; now?: number } = {},
): string => {
  const { progress = null, now = Date.now(), ...ui } = extra;
  const view = cardView(p, n, progress && progress.projectId === p.id ? progress : null, false, now);
  return renderToStaticMarkup(
    React.createElement(ProjectCardView, {
      project: p,
      notes: n,
      view,
      ui: { ...IDLE_CARD_UI, ...ui },
      on: NO_HANDLERS,
    }),
  );
};

/** The opening tag of the button with this test id, or '' when the page has none. */
const buttonTag = (html: string, id: string): string =>
  new RegExp(`<button[^>]*data-testid="${id}"[^>]*>`).exec(html)?.[0] ?? '';
const present = (html: string, id: string): boolean => buttonTag(html, id) !== '';
const disabled = (html: string, id: string): boolean => /\sdisabled=""/.test(buttonTag(html, id));
/** The text of the button with this test id, or null when the page has none. */
const textOf = (html: string, id: string): string | null =>
  new RegExp(`<button[^>]*data-testid="${id}"[^>]*>([^<]*)</button>`).exec(html)?.[1] ?? null;
/** The aria-label of every button with this test id, in page order. */
const labelsOf = (html: string, id: string): Array<string | undefined> =>
  [...html.matchAll(new RegExp(`<button[^>]*data-testid="${id}"[^>]*>`, 'g'))].map(
    (m) => /aria-label="([^"]*)"/.exec(m[0])?.[1],
  );
/** The opening tag of the first element with this name. */
const tagOf = (html: string, name: string): string => new RegExp(`<${name}[^>]*>`).exec(html)?.[0] ?? '';

const NOW = 1_000_000_000_000;
const done_ = (name: BuildStageRow['name'], extra: Partial<BuildStageRow> = {}): BuildStageRow => ({
  name,
  state: 'done',
  ...extra,
});
const running_ = (name: BuildStageRow['name'], extra: Partial<BuildStageRow> = {}): BuildStageRow => ({
  name,
  state: 'running',
  startedAt: NOW,
  ...extra,
});
const waiting_ = (name: BuildStageRow['name'], extra: Partial<BuildStageRow> = {}): BuildStageRow => ({
  name,
  state: 'waiting',
  ...extra,
});
const CAPPED = 'The AI provider changed. 12 of 20 topics have a page.';

describe('the notice of a meeting that ended with a reason', () => {
  const MESSAGE = 'The speech service disconnected, so the meeting ended.';
  const withEnded = (ended: string | null, projects: ProjectInfo[] = [project()]): string =>
    renderToStaticMarkup(
      React.createElement(HomeView, {
        projects,
        notes: { p1: status() },
        progress: null,
        connecting: false,
        connectError: null,
        onConnect: noop,
        onChanged: noop,
        onAsk: noop,
        onPrepare: noop,
        ended,
        onDismissEnded: noop,
        endedAlert: true,
      }),
    );

  it('shows the sentence as an alert, with a button named Dismiss', () => {
    const html = withEnded(MESSAGE);
    expect(html).toMatch(/<p[^>]*role="alert"[^>]*>[\s\S]*The speech service disconnected/);
    expect(html).toContain(MESSAGE);
    expect(textOf(html, 'meeting-ended-dismiss')).toBe('Dismiss');
  });

  it('is not there without a reason', () => {
    expect(withEnded(null)).not.toContain('meeting-ended');
  });

  it('shows on the empty Home too', () => {
    const html = withEnded(MESSAGE, []);
    expect(html).toContain(MESSAGE);
    expect(html).toContain('data-testid="home-empty"');
  });

  it('is one notice with one button', () => {
    const html = renderToStaticMarkup(React.createElement(MeetingEndedNotice, { message: MESSAGE, onDismiss: noop }));
    expect(html.match(/<button/g)).toHaveLength(1);
  });
});

describe('the empty home', () => {
  const html = renderToStaticMarkup(React.createElement(EmptyHome, { onConnect: noop, connecting: false }));

  it('has the view heading that takes focus and one button named Connect a project', () => {
    expect(tagOf(html, 'h1')).toContain('tabindex="-1"');
    expect(tagOf(html, 'h1')).toContain('data-view-heading="true"');
    expect(textOf(html, 'connect-project')).toBe('Connect a project');
    expect(html.match(/<button/g)).toHaveLength(1);
  });

  it('gives the time as the measured range of the typical builds', () => {
    const { min, max, filesMin, filesMax } = TYPICAL_PREPARE_MINUTES;
    expect(html).toContain(`${rangeText(min, max)} minutes`);
    expect(html).toContain(`${rangeText(filesMin, filesMax)} files`);
  });
});

describe('home with projects', () => {
  const two = [project({ id: 'a', name: 'alpha', active: true }), project({ id: 'b', name: 'beta', active: false })];
  const notes = { a: status(), b: status() };

  it('gives every prepared project a Start meeting button, the active one or not', () => {
    const html = home(two, notes);
    expect(html.match(/>Start meeting</g)).toHaveLength(2);
    expect(html.match(/data-testid="start-meeting"/g)).toHaveLength(2);
    expect(html.match(/data-testid="project-card"/g)).toHaveLength(2);
  });

  it('has one heading that takes focus and one Connect new project button', () => {
    const html = home(two, notes);
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(tagOf(html, 'h1')).toContain('tabindex="-1"');
    expect(tagOf(html, 'h1')).toContain('data-view-heading="true"');
    expect(html.match(/data-testid="connect-project"/g)).toHaveLength(1);
    expect(textOf(html, 'connect-project')).toBe('Connect new project');
    expect(disabled(html, 'connect-project')).toBe(false);
  });

  it('disables the connect button while a folder is being picked', () => {
    const html = renderToStaticMarkup(
      React.createElement(HomeView, {
        projects: two,
        notes,
        progress: null,
        connecting: true,
        connectError: null,
        onConnect: noop,
        onChanged: noop,
        onAsk: noop,
        onPrepare: noop,
      }),
    );
    expect(disabled(html, 'connect-project')).toBe(true);
  });

  it('keeps the list in the order it came in: the active project does not jump to the top', () => {
    const html = home(
      [project({ id: 'b', name: 'beta', active: false }), project({ id: 'a', name: 'alpha', active: true })],
      notes,
    );
    expect(html.indexOf('beta')).toBeLessThan(html.indexOf('alpha'));
  });

  it('says it once for all projects when no answers key is usable: one banner, a line on each card', () => {
    const noKey = {
      needsKey: true,
      needs: 'key' as const,
      keyProvider: 'Anthropic (Claude)',
      blocked: 'Add an API key for Anthropic (Claude) first.',
    };
    const html = home(two, { a: status(noKey), b: status(noKey) });
    expect(html.match(/role="alert"/g)).toHaveLength(1);
    const banner = /<p[^>]*data-testid="key-missing"[^>]*>(.*?)<\/p>/.exec(html)!;
    expect(banner[0]).toContain('role="alert"');
    expect(banner[1]).toContain('Anthropic (Claude)');
    expect(html.match(/data-testid="key-missing"/g)).toHaveLength(1);
    expect(textOf(html, 'open-settings-key')).toBe('Open Settings');
    expect(html.match(/data-testid="open-settings-key"/g)).toHaveLength(1);
    expect(html.split(KEY_NEEDED_LINE)).toHaveLength(3);
    expect(html).not.toContain(noKey.blocked);
    expect(html).not.toContain('data-testid="card-blocked"');
    // The two key lines have different ids, so each card's controls point at their own.
    const ids = [...html.matchAll(/id="([^"]*)"[^>]*data-testid="card-key-missing"/g)].map((m) => m[1]);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it('says a model is missing, in the banner and on each card, when the provider only lacks a model', () => {
    const noModel = {
      needsKey: true,
      needs: 'model' as const,
      keyProvider: 'Ollama',
      blocked: 'Choose a model for Ollama first.',
    };
    const html = home(two, { a: status(noModel), b: status(noModel) });
    expect(/<p[^>]*data-testid="key-missing"[^>]*>(.*?)<\/p>/.exec(html)![1]).toContain('Ollama');
    expect(html.split(MODEL_NEEDED_LINE)).toHaveLength(3);
    expect(html).not.toContain(KEY_NEEDED_LINE);
    expect(html.match(/data-testid="open-settings-key"/g)).toHaveLength(1);
  });

  it('shows no banner with a usable key, or before any status has loaded', () => {
    expect(home(two, { a: status(), b: status() })).not.toContain('key-missing');
    expect(home(two, {})).not.toContain('key-missing');
    expect(home(two, { a: status(), b: status() })).not.toContain(KEY_NEEDED_LINE);
  });

  it('gives each Start meeting and Ask a question a name with the project in it', () => {
    const html = home(two, { a: status(), b: status() });
    expect(labelsOf(html, 'start-meeting')).toEqual(['Start meeting for alpha', 'Start meeting for beta']);
    expect(labelsOf(html, 'ask-project-link')).toEqual(['Ask a question about alpha', 'Ask a question about beta']);
  });

  it('shows the empty home with no projects, and the connect error in an alert', () => {
    expect(home([], {})).toContain('data-testid="home-empty"');
    const withError = home(two, notes, { connectError: 'Already connecting a folder.' });
    expect(withError).toMatch(
      /role="alert"[^>]*data-testid="connect-error"|data-testid="connect-error"[^>]*role="alert"/,
    );
    expect(withError).toContain('Already connecting a folder.');
  });

  it('still renders a project whose folder was removed, and one with no notes status yet, with nothing to start', () => {
    const html = home([project({ folderExists: false }), project({ id: 'z', active: false })], {});
    expect(html.match(/data-testid="project-card"/g)).toHaveLength(2);
    expect(html).not.toContain('Start meeting');
    expect(html).not.toContain('data-testid="ask-project-link"');
  });
});

describe('the actions each state draws match what its view offers', () => {
  const noKey = (over: Partial<NotesStatus> = {}): NotesStatus =>
    status({ needsKey: true, needs: 'key', blocked: 'Add an API key first.', ...over });
  const states: Array<[string, ProjectInfo, NotesStatus | null]> = [
    ['not read', project({ indexed: false, hasIndexFile: false, summary: null }), status({ notes: [], consent: null })],
    ['not prepared', project(), status({ notes: [], consent: null })],
    ['preparing', project(), status({ running: true, notes: [], progress: null })],
    ['ready', project(), status()],
    ['reading, with notes', project({ indexing: true }), status()],
    [
      'out of date',
      project(),
      status({ notes: [{ id: 'n1', kind: 'feature', title: 'Billing', status: 'stale', updatedAt: 1 }] }),
    ],
    ['stopped', project(), status({ last: { reason: 'provider', message: CAPPED, spentUsd: 1, written: 1 } })],
    ['needs a key', project(), noKey()],
    ['needs a model', project(), noKey({ needs: 'model', keyProvider: 'Ollama' })],
  ];
  const FIX_IDS = ['read-project', 'prepare-notes', 'continue-preparing', 'catch-up'];

  it.each(states)('%s', (_name, p, n) => {
    const view = cardView(p, n, null, false, NOW);
    const html = card(p, n, { now: NOW });
    expect(present(html, 'start-meeting')).toBe(view.start === 'start');
    if (view.start === 'start') expect(disabled(html, 'start-meeting')).toBe(view.startDisabled);
    expect(present(html, 'ask-project-link')).toBe(view.ask);
    if (view.ask) expect(disabled(html, 'ask-project-link')).toBe(view.askDisabled);
    expect(FIX_IDS.filter((id) => present(html, id))).toHaveLength(view.fix ? 1 : 0);
    if (view.fix)
      expect(
        disabled(
          html,
          FIX_IDS.find((id) => present(html, id))!,
        ),
      ).toBe(view.fix.disabled);
  });
});

describe('a card with no usable answers key', () => {
  const blocked = 'Add an API key for Anthropic (Claude) first.';
  const noKey = status({ needsKey: true, needs: 'key', keyProvider: 'Anthropic (Claude)', blocked });
  const html = card(project({ active: false }), noKey, { menuOpen: true });

  it('disables Start meeting, Ask a question and the fix, and each points at the key line', () => {
    for (const id of ['start-meeting', 'ask-project-link', 'catch-up']) {
      expect(disabled(html, id), id).toBe(true);
      expect(buttonTag(html, id), id).toContain('aria-describedby="card-key-p1"');
    }
  });

  it('shows one short line with an id for the controls to point at, as plain status text and with no button of its own', () => {
    const line = /<p[^>]*data-testid="card-key-missing"[^>]*>(.*?)<\/p>/.exec(html)!;
    expect(line[0]).toContain('id="card-key-p1"');
    expect(line[0]).not.toContain('role=');
    expect(line[1]).toContain(KEY_NEEDED_LINE);
    expect(html).not.toContain('open-settings-key');
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain(blocked);
  });

  it('shows a stored did-not-start reason nowhere while the key line shows', () => {
    const last = { reason: 'not-started', message: 'Reading the project did not start.', spentUsd: 0, written: 0 };
    const h = card(project(), status({ needsKey: true, needs: 'key', consent: null, notes: [], last }));
    expect(h).not.toContain(last.message);
    expect(h).toContain(KEY_NEEDED_LINE);
  });

  it('leaves the menu items that need no key enabled', () => {
    for (const id of ['menu-coverage', 'remove-project']) {
      expect(present(html, id), id).toBe(true);
      expect(disabled(html, id), id).toBe(false);
    }
  });

  it('shows nothing of it with a usable key', () => {
    expect(card(project(), status())).not.toContain('open-settings-key');
    expect(card(project(), status())).not.toContain(KEY_NEEDED_LINE);
    expect(card(project(), status())).not.toContain('card-key-missing');
  });
});

describe('a project with pages but no agreement on record', () => {
  it('is not prepared: the files read, an enabled Prepare project, and no question or meeting', () => {
    const html = card(project(), status({ consent: { on: false } }));
    expect(html).toMatch(/data-testid="project-facts">[^<]*412/);
    expect(textOf(html, 'prepare-notes')).toBe('Prepare project');
    expect(disabled(html, 'prepare-notes')).toBe(false);
    expect(present(html, 'start-meeting')).toBe(false);
    expect(present(html, 'ask-project-link')).toBe(false);
    expect(html).not.toContain('data-testid="turn-on"');
  });
});

describe('the project card', () => {
  describe('a stopped card', () => {
    const stoppedCard = (reason: string, message: string): string =>
      card(project(), status({ last: { reason, message, spentUsd: 1, written: 1 } }));
    const lineOf = (html: string): string => {
      const at = html.indexOf('data-testid="card-stopped"');
      return html.slice(html.lastIndexOf('<p', at), html.indexOf('</p>', at));
    };
    it('puts the sentence under the facts line, with no cross for a limit', () => {
      const html = stoppedCard('provider', CAPPED);
      expect(html.indexOf('data-testid="project-facts"')).toBeLessThan(html.indexOf('data-testid="card-stopped"'));
      expect(lineOf(html)).toContain(CAPPED);
      expect(lineOf(html)).not.toContain('<svg');
    });
    it('an error line carries a cross as well as its colour', () => {
      const html = stoppedCard('error', 'The AI provider refused the key. Check the API key.');
      expect(lineOf(html)).toContain('The AI provider refused the key.');
      expect(lineOf(html)).toContain('<svg');
    });
    it('a very long sentence is shown whole, in one line element', () => {
      const long = `The AI provider said: ${'x'.repeat(400)}`;
      const html = stoppedCard('error', long);
      expect(lineOf(html)).toContain(long);
      expect(html.match(/data-testid="card-stopped"/g)).toHaveLength(1);
    });
    it('a stop the user asked for has no line', () => {
      expect(stoppedCard('cancelled', 'Stopped.')).not.toContain('card-stopped');
    });
  });

  it('shows the name, the path, the facts line and the actions', () => {
    const html = card(project(), status());
    expect(html).toContain('data-testid="project-card"');
    expect(tagOf(html, 'h2')).toContain('tabindex="-1"'); // Stop returns focus here
    expect(/<h2[^>]*>([^<]*)</.exec(html)?.[1]).toBe('payments-api');
    expect(html).toMatch(/data-testid="project-path"[^>]*>D:\\work\\payments-api</);
    expect(html).toContain('data-testid="project-facts"');
    expect(textOf(html, 'start-meeting')).toBe('Start meeting');
    expect(textOf(html, 'catch-up')).toBe('Catch up on changes');
    expect(textOf(html, 'ask-project-link')).toBe('Ask a question');
  });

  it('shows the catch-up result under the facts after a catch-up, and nothing before it', () => {
    expect(card(project(), status())).not.toContain('catch-up-result');
    const r: CatchUpResult = { changedFiles: 0, stalePages: 0, started: false, off: false, blocked: null };
    const html = card(project(), status(), { catchUp: r });
    expect(html).toMatch(/data-testid="catch-up-result"[^>]*>(<[^>]*>)*[^<]+/);
    expect(html.indexOf('project-facts')).toBeLessThan(html.indexOf('catch-up-result'));
  });

  it('shows the blocked sentence and disables the fix', () => {
    const blocked = 'Add an API key for Anthropic first.';
    const html = card(project(), status({ blocked }));
    expect(html).toContain('data-testid="card-blocked"');
    expect(html).toContain(blocked);
    expect(disabled(html, 'catch-up')).toBe(true);
  });

  it('shows the reason a prepare did not start as an alert, and nothing without one', () => {
    const sentence = 'Reading the project did not start. Try again.';
    const last = { reason: 'not-started', message: sentence, spentUsd: 0, written: 0 };
    const html = card(project(), status({ consent: null, notes: [], last }));
    expect(html).toMatch(
      /<p[^>]*role="alert"[^>]*data-testid="card-blocked"[^>]*>|<p[^>]*data-testid="card-blocked"[^>]*role="alert"[^>]*>/,
    );
    expect(html.slice(html.indexOf('data-testid="card-blocked"'))).toContain(sentence);
    expect(card(project(), status({ consent: null, notes: [] }))).not.toContain('data-testid="card-blocked"');
  });

  it('labels the confirmation group by its question, not by the word Confirm', () => {
    const html = card(project(), status(), { confirm: 'remove' });
    const group = /<div[^>]*role="group"[^>]*>/.exec(html)![0];
    const id = /aria-labelledby="([^"]+)"/.exec(group)![1];
    expect(group).not.toContain('aria-label="Confirm"');
    const question = new RegExp(`id="${id}"[^>]*>([^<]+)<`).exec(html);
    expect(question?.[1].trim().length).toBeGreaterThan(0);
  });

  it('says why Home is blank, as an alert, when the projects could not be read', () => {
    const html = renderToStaticMarkup(React.createElement(HomeLoadError));
    expect(html).toMatch(
      /<p[^>]*role="alert"[^>]*data-testid="home-load-error"|<p[^>]*data-testid="home-load-error"[^>]*role="alert"/,
    );
  });

  describe('the live status', () => {
    const live = (html: string): string => {
      expect(html.match(/data-testid="card-live"/g)).toHaveLength(1);
      const tag = /<[^>]*data-testid="card-live"[^>]*>/.exec(html)![0];
      expect(tag).toContain('role="status"');
      expect(tag).toContain('aria-live="polite"');
      const start = html.indexOf(tag) + tag.length;
      return html.slice(start, html.indexOf('</', start));
    };
    const wordOf = (p: ProjectInfo, n: NotesStatus | null): string => cardView(p, n, null, false, NOW).statusText;
    it('holds the status word in every state', () => {
      const stopped = status({ last: { reason: 'provider', message: CAPPED, spentUsd: 1, written: 1 } });
      const cases: Array<[ProjectInfo, NotesStatus | null]> = [
        [project(), status()],
        [project(), status({ running: true, progress: null })],
        [project({ indexing: true }), null],
        [project({ folderExists: false }), status()],
      ];
      for (const [p, n] of cases) {
        const word = wordOf(p, n);
        expect(word.length).toBeGreaterThan(0);
        expect(live(card(p, n, { now: NOW }))).toContain(word);
      }
      expect(live(card(project(), stopped))).toBe(`${wordOf(project(), stopped)}. ${CAPPED}`);
    });
    it('never holds the progress line, which changes every second', () => {
      const runningStatus = status({
        running: true,
        progress: {
          written: 3,
          planned: 9,
          steps: 4,
          spentUsd: 0.2,
          priced: true,
          rows: [running_('decisions', { done: 64, total: 150 })],
        },
      });
      const html = card(project(), runningStatus, { now: NOW });
      expect(html).toContain('data-testid="connect-progress"');
      expect(html).toContain('64 of 150');
      expect(live(html)).not.toMatch(/\d+ of \d+|about|left|estimate|\$/);
      const readyStatus = status({
        running: true,
        progress: {
          written: 9,
          planned: 9,
          steps: 4,
          spentUsd: 0.2,
          ready: true,
          rows: [running_('history', { done: 3, total: 8 })],
        },
      });
      const ready = card(project(), readyStatus, { now: NOW });
      const background = cardView(project(), readyStatus, null, false, NOW).background!;
      expect(ready).toContain(background);
      expect(live(ready)).not.toContain(background);
    });
    it('adds the catch-up result or the reason after the status word', () => {
      const result: CatchUpResult = { changedFiles: 0, stalePages: 0, started: false, off: false, blocked: null };
      const word = wordOf(project(), status());
      const withResult = live(card(project(), status(), { catchUp: result }));
      expect(withResult.startsWith(word)).toBe(true);
      expect(withResult.length).toBeGreaterThan(word.length);
      const last = {
        reason: 'not-started',
        message: 'Reading the project did not start. Try again.',
        spentUsd: 0,
        written: 0,
      };
      const notStarted = status({ consent: null, notes: [], last });
      const text = live(card(project(), notStarted));
      expect(text.startsWith(wordOf(project(), notStarted))).toBe(true);
      expect(text).toContain(last.message);
    });
  });

  it('shows the project read as one running row and the existing Stop while reading, with no fix and no cost', () => {
    const html = card(project({ indexing: true }), null, { now: NOW });
    expect(html).toContain('data-testid="connect-progress"');
    expect(html).toMatch(/<li[^>]*data-testid="progress-row-index"/);
    expect(html).not.toContain('data-testid="progress-cost"');
    expect(html).not.toContain('data-testid="progress-left"');
    expect(present(html, 'cancel-index')).toBe(true);
    expect(present(html, 'stop-build')).toBe(false);
    expect(present(html, 'catch-up')).toBe(false);
    expect(present(html, 'start-meeting')).toBe(false);
    expect(present(html, 'ask-project-link')).toBe(false);
  });

  describe('the progress rows', () => {
    const rows = [
      done_('map', { ms: 125_000, topics: 31 }),
      running_('decisions', { done: 64, total: 150, startedAt: NOW - 128_000 }),
      waiting_('pages', { total: 20 }),
      waiting_('files'),
    ];
    const preparing = status({
      running: true,
      notes: [],
      progress: { written: 0, planned: 0, steps: 3, spentUsd: 1.2, priced: true, estimated: true, rows },
    });
    const html = card(project(), preparing, { now: NOW });
    const row = (page: string, key: string): string =>
      new RegExp(`<li[^>]*data-testid="progress-row-${key}"[^>]*>.*?</li>`).exec(page)![0];

    it('is an ordered list inside connect-progress with one item per row, in order', () => {
      expect(html).toContain('data-testid="connect-progress"');
      expect(html.match(/<ol /g)).toHaveLength(1);
      const keys = [...html.matchAll(/data-testid="progress-row-([a-z]+)"/g)].map((m) => m[1]);
      expect(keys).toEqual(['index', 'map', 'decisions', 'pages', 'files']);
    });

    it('says each state in words for screen readers, and hides the picture from them', () => {
      const word = (key: string): string => /<span class="hd-visually-hidden">([^<]+)<\/span>/.exec(row(html, key))![1];
      expect(new Set([word('map'), word('decisions'), word('pages')]).size).toBe(3);
      expect(word('files')).toBe(word('pages'));
      expect(row(html, 'map')).toContain('aria-hidden="true"');
    });

    it('shows the count and the time of each row: the time taken of a finished row, the time left of the others', () => {
      expect(row(html, 'decisions')).toContain('64 of 150');
      // The history is read on after ready, so its row gives no time.
      expect(row(html, 'decisions')).not.toContain('min');
      expect(row(html, 'map')).toContain('31');
      expect(row(html, 'map')).toContain('2 min 5 s');
    });

    it('shows the time left as an estimate, a note and the Stop of the build, with no dollar figure', () => {
      const left = cardView(project(), preparing, null, false, NOW).progress?.left;
      expect(left).toBeTruthy();
      expect(html).toMatch(new RegExp(`data-testid="progress-left">[^<]*${left}`));
      expect(html).toContain('data-testid="progress-note"');
      expect(html).not.toContain('data-testid="progress-cost"');
      expect(html).not.toContain('$');
      expect(html.match(/data-testid="stop-build"/g)).toHaveLength(1);
      expect(html).not.toContain('data-testid="cancel-index"');
    });

    it('has no Start meeting and no fix during a first prepare, and a disabled Start meeting while a later run adds to notes', () => {
      expect(present(html, 'start-meeting')).toBe(false);
      expect(present(html, 'catch-up')).toBe(false);
      const later = card(
        project(),
        status({
          running: true,
          progress: { written: 0, planned: 0, steps: 3, spentUsd: 1.2, priced: true, estimated: true, rows },
        }),
        { now: NOW },
      );
      expect(disabled(later, 'start-meeting')).toBe(true);
    });

    it('after ready, shows Start meeting enabled, Ask, one quiet line with the counts and Stop, and no rows', () => {
      const r = card(
        project(),
        status({
          running: true,
          progress: {
            written: 9,
            planned: 9,
            steps: 4,
            spentUsd: 0.2,
            priced: true,
            ready: true,
            rows: [done_('map', { ms: 40_000 }), running_('history', { done: 3, total: 8 })],
          },
        }),
        { now: NOW },
      );
      expect(present(r, 'start-meeting')).toBe(true);
      expect(disabled(r, 'start-meeting')).toBe(false);
      expect(present(r, 'ask-project-link')).toBe(true);
      expect(r).toMatch(/<p[^>]*data-testid="progress-background"[^>]*>[^<]*3 of 8/);
      expect(present(r, 'stop-build')).toBe(true);
      expect(r).not.toContain('connect-progress');
      expect(present(r, 'catch-up')).toBe(false);
    });

    it('names what Stop stops: the accessible name has the project and is the one stopButton gives', () => {
      expect(buttonTag(html, 'stop-build')).toContain(
        `aria-label="${stopButton('build', 'payments-api', false).ariaLabel}"`,
      );
      expect(buttonTag(card(project({ indexing: true }), null, { now: NOW }), 'cancel-index')).toContain(
        `aria-label="${stopButton('index', 'payments-api', false).ariaLabel}"`,
      );
    });

    it('has one Stop in reading, preparing and ready-and-running', () => {
      const reading = card(project({ indexing: true }), null, { now: NOW });
      const ready = card(
        project(),
        status({
          running: true,
          progress: {
            written: 9,
            planned: 9,
            steps: 4,
            spentUsd: 0.2,
            priced: true,
            ready: true,
            rows: [done_('map', { ms: 40_000 }), running_('history', { done: 3, total: 8 })],
          },
        }),
        { now: NOW },
      );
      expect(reading.match(/data-testid="cancel-index"/g)).toHaveLength(1);
      expect(ready.match(/data-testid="stop-build"/g)).toHaveLength(1);
      expect(html.match(/data-testid="stop-build"/g)).toHaveLength(1);
    });

    it('draws no list element when there are no rows', () => {
      const view = { rows: [], left: null, note: false };
      expect(renderToStaticMarkup(React.createElement(ProgressRows, { view }))).not.toContain('<ol');
    });
  });

  it('shows the Prepare project button and no question or meeting for a project with no index', () => {
    const html = card(
      project({ indexed: false, hasIndexFile: false, summary: null }),
      status({ notes: [], consent: null }),
    );
    expect(textOf(html, 'read-project')).toBe('Prepare project');
    expect(disabled(html, 'read-project')).toBe(false);
    expect(present(html, 'ask-project-link')).toBe(false);
    expect(present(html, 'start-meeting')).toBe(false);
  });

  it('shows the history note when there is one', () => {
    expect(card(project(), status({ staleNote: 'Some pages are out of date.' }))).toContain(
      'data-testid="notes-stale-note"',
    );
    expect(card(project(), status())).not.toContain('notes-stale-note');
  });

  it('leaves out the line about old pages where the card does not offer the catch-up it names', () => {
    // The line is main's and names Catch up on changes. A stopped card offers Continue preparing and says why it stopped.
    const stopped = card(
      project(),
      status({ staleNote: 'STALE-LINE', last: { reason: 'error', message: 'It stopped.', written: 0, spentUsd: 0 } }),
    );
    expect(stopped).toContain('Continue preparing');
    expect(stopped).not.toContain('STALE-LINE');
  });

  it('has a menu button that reports closed by default, and a list only when open', () => {
    const closed = card(project(), status());
    expect(closed).toMatch(/aria-expanded="false"/);
    expect(closed).not.toContain('data-testid="menu-coverage"');
    const open = card(project(), status(), { menuOpen: true });
    expect(open).toMatch(/aria-expanded="true"/);
    expect(open).toContain('data-testid="menu-coverage"');
  });

  it('is a disclosure: the button controls the list by id, and the list holds plain buttons', () => {
    const open = card(project(), status(), { menuOpen: true });
    expect(open).not.toContain('role="menu"');
    expect(open).not.toContain('role="menuitem"');
    expect(open).not.toContain('aria-haspopup');
    const controls =
      /data-testid="card-menu"[^>]*aria-controls="([^"]+)"|aria-controls="([^"]+)"[^>]*data-testid="card-menu"/.exec(
        open,
      );
    const listId = controls?.[1] ?? controls?.[2];
    expect(listId).toBeTruthy();
    expect(open).toContain(`id="${listId}"`);
  });

  it('puts the safe choice first in line for focus when a question opens', () => {
    const html = card(project(), status(), { confirm: 'remove' });
    expect(html.match(/data-autofocus="true"/g)).toHaveLength(1);
    expect(buttonTag(html, 'remove-project-no')).toContain('data-autofocus="true"');
  });

  it('lists a menu item only when its flag is true', () => {
    const ready = card(project(), status(), { menuOpen: true });
    expect(textOf(ready, 'menu-coverage')).toBe('What was read');
    expect(textOf(ready, 'remove-project')).toBe('Remove project');
    const bare = card(
      project({ hasIndexFile: false, summary: null, indexed: false }),
      status({ consent: null, notes: [] }),
      { menuOpen: true },
    );
    expect(bare).not.toContain('data-testid="menu-coverage"');
    expect(bare).toContain('data-testid="remove-project"');
  });

  it('asks inside the card before removing, with a button to go on and a button to keep the project', () => {
    const remove = card(project(), status(), { confirm: 'remove' });
    expect(present(remove, 'remove-project-yes')).toBe(true);
    expect(present(remove, 'remove-project-no')).toBe(true);
    const idle = card(project(), status());
    expect(present(idle, 'remove-project-yes')).toBe(false);
    expect(present(idle, 'remove-project-no')).toBe(false);
  });

  it('on a Mac the remove question says this Mac', () => {
    (globalThis as { window?: unknown }).window = { howdunnit: { hostPlatform: () => 'darwin' } };
    try {
      const html = card(project(), status(), { confirm: 'remove' });
      expect(html).toMatch(/this Mac/);
      expect(html).not.toMatch(/this PC/);
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
  });
});

describe('confirmReducer', () => {
  it('asks and returns to idle on keep', () => {
    expect(confirmReducer('idle', { type: 'ask-remove' })).toBe('remove');
    expect(confirmReducer('remove', { type: 'keep' })).toBe('idle');
  });
  it('Escape returns to idle from every state', () => {
    for (const s of ['idle', 'remove'] as const) expect(confirmReducer(s, { type: 'escape' })).toBe('idle');
  });
});

describe('escapeTarget', () => {
  it('names what Escape closes first: a question, then the menu; each returns focus to the menu button', () => {
    expect(escapeTarget({ confirm: 'remove', menu: true })).toBe('confirm');
    expect(escapeTarget({ confirm: 'idle', menu: true })).toBe('menu');
    expect(escapeTarget({ confirm: 'idle', menu: false })).toBeNull();
  });
});

describe('the card view draws the state it is given', () => {
  it('opens the What was read list with the file count', () => {
    const html = card(project(), status(), { coverageOpen: true });
    expect(html).toContain('data-testid="coverage"');
    expect(html).toMatch(/data-testid="coverage"[^>]*>.*412/);
  });
  it('shows a failed action as an alert, and holds the actions while one runs', () => {
    const html = card(project(), status(), { error: 'Not available from this window.', working: true });
    expect(html).toMatch(/role="alert" data-testid="card-error"/);
    expect(html).toContain('Not available from this window.');
    for (const id of ['start-meeting', 'catch-up', 'ask-project-link']) expect(disabled(html, id), id).toBe(true);
  });
  it('shows the stopping state of the Stop that was pressed, disabled', () => {
    const running = status({
      running: true,
      progress: { written: 9, planned: 9, steps: 4, spentUsd: 0.2, ready: true },
    });
    const html = card(project(), running, { stopping: 'build', now: NOW });
    const pressed = stopButton('build', 'payments-api', true);
    expect(html).toContain(pressed.label);
    expect(disabled(html, 'stop-build')).toBe(true);
  });
  it('the card as Home draws it is the view with no state of its own', () => {
    const p = project();
    const n = status();
    const home = renderToStaticMarkup(
      React.createElement(ProjectCard, {
        project: p,
        notes: n,
        progress: null,
        onChanged: noop,
        onAsk: noop,
        onPrepare: noop,
      }),
    );
    expect(home).toBe(card(p, n));
  });
});

describe('a meeting that stops the history of a ready project', () => {
  const notes = [
    { id: 'f', kind: 'feature', title: 'Billing', status: 'fresh', updatedAt: NOW },
  ] as NotesStatus['notes'];
  const last = {
    reason: 'finished',
    message: '',
    spentUsd: 0,
    written: 0,
    historyStop: { code: 'meeting', message: 'WHAT TO DO' },
  };

  it('describes the greyed button by the one line that says why', () => {
    const n = status({ notes, usable: true, pendingHistory: 4, last, blocked: 'WHY NOT NOW' });
    const html = card(project(), n, { now: NOW });
    expect(disabled(html, 'read-rest')).toBe(true);
    const id = /aria-describedby="([^"]+)"/.exec(buttonTag(html, 'read-rest'))?.[1];
    expect(html).toMatch(new RegExp(`id="${id}"[^>]*>[^<]*WHAT TO DO`));
    expect(html).not.toContain('WHY NOT NOW');
    // With nothing to grey, nothing is described.
    const free = card(project(), { ...n, blocked: null }, { now: NOW });
    expect(buttonTag(free, 'read-rest')).not.toContain('aria-describedby');
  });
});

describe('a ready project with history left unread', () => {
  const notes = [
    { id: 'f', kind: 'feature', title: 'Billing', status: 'fresh', updatedAt: NOW },
  ] as NotesStatus['notes'];
  const html = card(project(), status({ notes, usable: true, pendingHistory: 4 }), { now: NOW });

  it('names the project on the button that reads the rest, beside Start meeting and Ask', () => {
    expect(textOf(html, 'read-rest')).toBe('Read the rest');
    expect(labelsOf(html, 'read-rest')).toEqual(['Read the rest of the history of payments-api']);
    for (const id of ['read-rest', 'start-meeting', 'ask-project-link']) expect(disabled(html, id)).toBe(false);
    expect(present(html, 'start-meeting')).toBe(true);
    expect(present(html, 'ask-project-link')).toBe(true);
  });
});
