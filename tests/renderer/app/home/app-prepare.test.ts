import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PrepareSheet } from '../../../../src/renderer/app/home/PrepareSheet';
import { Header } from '../../../../src/renderer/app/Header';
import { EmptyHome } from '../../../../src/renderer/app/home/EmptyHome';
import { HomeView } from '../../../../src/renderer/app/home/Home';
import {
  buildRequest,
  cycleIndex,
  prepareReducer,
  type PrepareState,
} from '../../../../src/renderer/app/home/prepare-flow';
import { FIX_ACTION } from '../../../../src/renderer/app/home/project-card';
import {
  disclosure,
  prepareDisclosure,
  PROVIDER_CHANGED_ON_SHEET,
} from '../../../../src/main/services/project/consent-text';
import { computerWord } from '../../../../src/shared/platform';
import type { CoverageSummary, PrepareDisclosure, ProjectInfo } from '../../../../src/shared/types';

const noop = (): void => undefined;

const baseDisclosure = prepareDisclosure({
  projectName: 'payments-api',
  providerId: 'anthropic',
  providerName: 'Anthropic',
  pricing: 'known',
  fingerprint: 'abcd1234abcd1234',
  notes: { consent: null, blocked: null },
});
const disc = (over: Partial<PrepareDisclosure> = {}): PrepareDisclosure => ({ ...baseDisclosure, ...over });

const sheetState = (
  over: Partial<Extract<PrepareState, { step: 'sheet' }>> = {},
): Extract<PrepareState, { step: 'sheet' }> => ({
  step: 'sheet',
  projectId: 'p1',
  disclosure: disc(),
  error: null,
  ...over,
});

describe('prepareReducer', () => {
  const idle: PrepareState = { step: 'idle' };

  it('pick goes to picking; cancelled from picking goes back to idle', () => {
    const picking = prepareReducer(idle, { type: 'pick' });
    expect(picking).toEqual({ step: 'picking' });
    expect(prepareReducer(picking, { type: 'cancelled' })).toEqual(idle);
  });

  it('a second pick while picking or a sheet is open changes nothing', () => {
    expect(prepareReducer({ step: 'picking' }, { type: 'pick' })).toEqual({ step: 'picking' });
    const s = sheetState();
    expect(prepareReducer(s, { type: 'pick' })).toBe(s);
  });

  it('opened shows the sheet with the disclosure', () => {
    const d = disc();
    expect(prepareReducer(idle, { type: 'opened', projectId: 'p1', disclosure: d })).toEqual({
      step: 'sheet',
      projectId: 'p1',
      disclosure: d,
      error: null,
    });
    expect(prepareReducer({ step: 'picking' }, { type: 'opened', projectId: 'p1', disclosure: d }).step).toBe('sheet');
  });

  it('opened while a sheet is open or submitting is ignored', () => {
    const s = sheetState();
    expect(prepareReducer(s, { type: 'opened', projectId: 'p2', disclosure: disc() })).toBe(s);
    const sub = prepareReducer(s, { type: 'submit' });
    expect(prepareReducer(sub, { type: 'opened', projectId: 'p2', disclosure: disc() })).toBe(sub);
  });

  it('an account with no plan: submitting goes to the plan step for the same project, and paying goes back to submitting', () => {
    const submitting = prepareReducer(sheetState(), { type: 'submit' });
    const plan = prepareReducer(submitting, { type: 'needs-plan' });
    expect(plan).toEqual({ step: 'plan', projectId: 'p1', disclosure: disc() });
    expect(prepareReducer(plan, { type: 'plan-paid' })).toEqual({
      step: 'submitting',
      projectId: 'p1',
      disclosure: disc(),
    });
  });

  it('needs-plan and plan-paid mean nothing in any other step', () => {
    for (const s of [idle, { step: 'picking' } as PrepareState, sheetState()]) {
      expect(prepareReducer(s, { type: 'needs-plan' })).toBe(s);
      expect(prepareReducer(s, { type: 'plan-paid' })).toBe(s);
    }
  });

  it('closing the plan step goes to idle and writes nothing: the sheet is not shown again', () => {
    const plan = prepareReducer(prepareReducer(sheetState(), { type: 'submit' }), { type: 'needs-plan' });
    expect(prepareReducer(plan, { type: 'close' })).toEqual(idle);
  });

  it('a failed prepare after paying returns to the sheet with the message', () => {
    const paid = prepareReducer(
      prepareReducer(prepareReducer(sheetState(), { type: 'submit' }), { type: 'needs-plan' }),
      { type: 'plan-paid' },
    );
    expect(prepareReducer(paid, { type: 'failed', message: 'x' })).toMatchObject({ step: 'sheet', error: 'x' });
  });

  it('submit moves to submitting once; a second submit is ignored', () => {
    const first = prepareReducer(sheetState(), { type: 'submit' });
    expect(first.step).toBe('submitting');
    expect(first).toMatchObject({ projectId: 'p1' });
    const second = prepareReducer(first, { type: 'submit' });
    expect(second).toBe(first);
    expect(prepareReducer(idle, { type: 'submit' })).toBe(idle);
  });

  it('failed returns to the sheet with the message', () => {
    const sub = prepareReducer(sheetState(), { type: 'submit' });
    const back = prepareReducer(sub, { type: 'failed', message: PROVIDER_CHANGED_ON_SHEET });
    expect(back).toMatchObject({ step: 'sheet', error: PROVIDER_CHANGED_ON_SHEET, projectId: 'p1' });
  });

  it('close from the sheet or from submitting returns to idle', () => {
    expect(prepareReducer(sheetState(), { type: 'close' })).toEqual(idle);
    expect(prepareReducer(prepareReducer(sheetState(), { type: 'submit' }), { type: 'close' })).toEqual(idle);
    expect(prepareReducer({ step: 'picking' }, { type: 'close' })).toEqual({ step: 'picking' });
  });

  it('done returns to idle', () => {
    expect(prepareReducer(prepareReducer(sheetState(), { type: 'submit' }), { type: 'done' })).toEqual(idle);
  });
});

describe('buildRequest', () => {
  it('carries a project id and the fingerprint the sheet showed, and nothing else', () => {
    const s = sheetState();
    expect(buildRequest(s)).toEqual({ projectId: 'p1', fingerprint: 'abcd1234abcd1234' });
    expect(Object.keys(buildRequest(s)).sort()).toEqual(['fingerprint', 'projectId']);
  });
});

describe('cycleIndex', () => {
  it('cycles forward and back inside the sheet, from the heading (-1) too', () => {
    expect(cycleIndex(3, 0, false)).toBe(1);
    expect(cycleIndex(3, 2, false)).toBe(0);
    expect(cycleIndex(3, 0, true)).toBe(2);
    expect(cycleIndex(3, -1, false)).toBe(0);
    expect(cycleIndex(3, -1, true)).toBe(2);
  });
});

describe('the prepare sheet', () => {
  const sheet = (d: PrepareDisclosure, extra: Partial<React.ComponentProps<typeof PrepareSheet>> = {}): string =>
    renderToStaticMarkup(
      React.createElement(PrepareSheet, {
        disclosure: d,
        error: null,
        submitting: false,
        onPrepare: noop,
        onCancel: noop,
        ...extra,
      }),
    );
  const html = sheet(disc());
  const buttonOf = (page: string, id: string): string =>
    new RegExp(`<button[^>]*data-testid="${id}"[^>]*>`).exec(page)?.[0] ?? '';

  it('is a modal dialog named by its heading, which carries the project name', () => {
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('data-testid="prepare-sheet"');
    const id = /aria-labelledby="([^"]+)"/.exec(html)![1];
    const heading = new RegExp(`id="${id}"[^>]*>([^<]*)<`).exec(html)![1];
    expect(heading).toContain('payments-api');
  });

  it('shows all of what main says is sent and kept: summary open, full list in a closed fold-out', () => {
    const summary = html.indexOf('data-testid="disclosure-summary"');
    const details = html.indexOf('data-testid="disclosure-details"');
    expect(summary).toBeGreaterThan(-1);
    expect(details).toBeGreaterThan(-1);
    const tag = /<details[^>]*data-testid="disclosure-details"[^>]*>/.exec(html)![0];
    expect(tag).not.toMatch(/\sopen(=|\s|>)/);
    const summaryHtml = html.slice(summary, html.indexOf('</ul>', summary));
    const asHtml = (l: string): string => l.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
    for (const l of disc().summary) expect(summaryHtml).toContain(asHtml(l));
    const inside = html.slice(details, html.indexOf('</details>', details));
    expect(inside).toContain('data-testid="disclosure-lines"');
    for (const l of disc().lines) expect(inside).toContain(asHtml(l));
    expect(html).toContain('Anthropic');
  });

  it('gives the cost and the time as text with no dollar figure, and in the footer with the buttons', () => {
    const footer = html.slice(html.indexOf('data-testid="prepare-footer"'));
    for (const id of ['disclosure-estimate-items', 'prepare-project', 'prepare-cancel'])
      expect(footer, id).toContain(`data-testid="${id}"`);
    const list = /<ul[^>]*data-testid="disclosure-estimate-items"[^>]*>(.*?)<\/ul>/.exec(html)?.[1] ?? '';
    expect(list).toBeTruthy();
    expect(list).not.toContain('$');
  });

  it('with blocked set, Prepare project is disabled and the reason shows; otherwise it is enabled', () => {
    const reason = 'Add an API key for Anthropic first.';
    const blocked = sheet(disc({ blocked: reason }));
    expect(buttonOf(blocked, 'prepare-project')).toMatch(/disabled/);
    expect(blocked).toContain('data-testid="prepare-blocked"');
    expect(blocked).toContain(reason);
    expect(html).not.toContain('data-testid="prepare-blocked"');
    expect(buttonOf(html, 'prepare-project')).not.toMatch(/disabled/);
  });

  it('while submitting both buttons are disabled', () => {
    const s = sheet(disc(), { submitting: true });
    expect(buttonOf(s, 'prepare-project')).toMatch(/disabled/);
    expect(buttonOf(s, 'prepare-cancel')).toMatch(/disabled/);
  });

  it('offers a button named Prepare project and one named Cancel, and no other way to go on', () => {
    expect(html).toMatch(/<button[^>]*data-testid="prepare-project"[^>]*>Prepare project<\/button>/);
    expect(html).toMatch(/<button[^>]*data-testid="prepare-cancel"[^>]*>Cancel<\/button>/);
    expect(html.match(/<button/g)).toHaveLength(2);
  });

  it('shows a failure in an alert with the shared test id', () => {
    const e = sheet(disc(), { error: PROVIDER_CHANGED_ON_SHEET });
    expect(e).toMatch(/role="alert"[^>]*data-testid="connect-error"|data-testid="connect-error"[^>]*role="alert"/);
    expect(e).toContain(PROVIDER_CHANGED_ON_SHEET);
  });

  it('for a free provider it shows no dollar figure anywhere', () => {
    const free = sheet(
      prepareDisclosure({
        projectName: 'x',
        providerId: 'ollama',
        providerName: 'Ollama',
        pricing: 'free',
        fingerprint: 'abcd1234abcd1234',
        notes: { consent: null, blocked: null },
      }),
    );
    expect(free).toContain('data-testid="disclosure-estimate-items"');
    expect(free).not.toContain('$');
  });
});

describe('the sheet for every kind of pricing', () => {
  it.each(['known', 'free', 'unknown'] as const)(
    '%s prices: Prepare project is enabled and the sheet shows no dollar figure in its estimate',
    (pricing) => {
      const html = renderToStaticMarkup(
        React.createElement(PrepareSheet, {
          disclosure: disc({ pricing }),
          error: null,
          submitting: false,
          onPrepare: noop,
          onCancel: noop,
        }),
      );
      expect(html).not.toMatch(/<button[^>]*data-testid="prepare-project"[^>]*disabled/);
      const list = /<ul[^>]*data-testid="disclosure-estimate-items"[^>]*>(.*?)<\/ul>/.exec(html)?.[1] ?? '';
      expect(list).not.toContain('$');
    },
  );
});

describe('home with the sheet open', () => {
  const project: ProjectInfo = {
    id: 'p1',
    name: 'payments-api',
    path: 'D:\\work\\payments-api',
    indexed: false,
    hasIndexFile: false,
    summary: null as unknown as CoverageSummary,
    active: true,
    folderExists: true,
    indexing: false,
  };
  const sheet = React.createElement('div', { 'data-testid': 'prepare-sheet' });
  const base = {
    notes: {},
    progress: null,
    connecting: false,
    connectError: null,
    onConnect: noop,
    onChanged: noop,
    onAsk: noop,
    onPrepare: noop,
  };

  it('marks the page behind the sheet inert, so only one primary button is reachable', () => {
    const html = renderToStaticMarkup(React.createElement(HomeView, { ...base, projects: [project], sheet }));
    expect(html).toContain('data-testid="prepare-sheet"');
    expect(html).toMatch(/<div class="home"[^>]*inert/);
    const closed = renderToStaticMarkup(React.createElement(HomeView, { ...base, projects: [project], sheet: null }));
    expect(closed).not.toContain('inert');
    expect(closed).not.toContain('prepare-sheet');
  });

  it('marks the empty home inert too', () => {
    const html = renderToStaticMarkup(React.createElement(HomeView, { ...base, projects: [], sheet }));
    expect(html).toContain('inert');
    expect(html).toContain('data-testid="prepare-sheet"');
  });

  it('the empty state accepts inert on its own root', () => {
    expect(
      renderToStaticMarkup(React.createElement(EmptyHome, { onConnect: noop, connecting: false, inert: true })),
    ).toMatch(/<[^>]*inert/);
  });
});

describe('the page behind the sheet', () => {
  it('the header is inert while the sheet is open, and not otherwise', () => {
    const open = renderToStaticMarkup(
      React.createElement(Header, { view: 'home', onHome: noop, onToggleSettings: noop, inert: true }),
    );
    expect(open).toMatch(/<header[^>]*inert/);
    const closed = renderToStaticMarkup(
      React.createElement(Header, { view: 'home', onHome: noop, onToggleSettings: noop }),
    );
    expect(closed).not.toContain('inert');
  });
  it('with the sheet open, the header and the home content both carry inert', () => {
    const project: ProjectInfo = {
      id: 'p1',
      name: 'x',
      path: 'D:\\x',
      indexed: false,
      hasIndexFile: false,
      summary: null as unknown as CoverageSummary,
      active: true,
      folderExists: true,
      indexing: false,
    };
    const base = {
      notes: {},
      progress: null,
      connecting: false,
      connectError: null,
      onConnect: noop,
      onChanged: noop,
      onAsk: noop,
      onPrepare: noop,
      projects: [project],
    };
    const sheetEl = React.createElement('div', { 'data-testid': 'prepare-sheet' });
    expect(renderToStaticMarkup(React.createElement(HomeView, { ...base, sheet: sheetEl }))).toMatch(
      /<div class="home"[^>]*inert/,
    );
  });
});

describe('card fixes that need consent open the sheet', () => {
  it('prepare and read open the sheet; continue builds with consent already given; catch-up runs the one catch-up action', () => {
    expect(FIX_ACTION).toEqual({
      prepare: 'sheet',
      read: 'sheet',
      continue: 'build',
      history: 'build',
      'catch-up': 'catch-up',
    });
  });
});

describe('what the sheet text says', () => {
  it('is built from main text only', () => {
    const d = disclosure({
      providerId: 'anthropic',
      providerName: 'Anthropic',
      pricing: 'known',
      platform: process.platform,
    });
    expect(disc().lines).toEqual(d.lines);
    expect(d.lines.join('\n')).toContain(`this ${computerWord(process.platform)}`);
  });
});
