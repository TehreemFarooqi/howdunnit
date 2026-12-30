import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HomeView } from '../../../../src/renderer/app/home/Home';
import { AskView } from '../../../../src/renderer/app/ask/AskView';
import { cardView } from '../../../../src/renderer/app/home/project-card';
import type { AccountView } from '../../../../src/renderer/app/account/account-view';
import { DEFAULT_SETTINGS } from '../../../../src/shared/constants';
import { homeProject, notesStatus } from '../../../helpers/home-fixtures';

const noop = (): void => undefined;
const p = homeProject();
const ready = notesStatus();

const home = (account: AccountView, projects = [p]): string =>
  renderToStaticMarkup(
    React.createElement(HomeView, {
      projects,
      notes: { [p.id]: ready },
      progress: null,
      connecting: false,
      connectError: null,
      onConnect: noop,
      onChanged: noop,
      onAsk: noop,
      onPrepare: noop,
      account,
      provider: 'howdunnit',
    }),
  );

const buttonNames = (html: string): string[] =>
  [...html.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)].map((m) =>
    // The text nodes inside the button, joined: what a person reads as its name.
    [...`>${m[1]}<`.matchAll(/>([^<]*)</g)]
      .map((t) => t[1])
      .join('')
      .trim(),
  );
const tagOf = (html: string, testId: string): string =>
  new RegExp(`<button\\b[^>]*data-testid="${testId}"[^>]*>`).exec(html)?.[0] ?? '';
const blockOf = (html: string): string | undefined => /data-block="([^"]*)"/.exec(html)?.[1];

describe('Home with the account as the answers provider', () => {
  it('signed out with no project is the welcome page, which offers Create account and Sign in and nothing about own keys, and no Connect a project', () => {
    const html = home('signed-out', []);
    expect(html).toContain('data-testid="home-welcome"');
    expect(buttonNames(html)).toEqual(expect.arrayContaining(['Create account', 'Sign in']));
    expect(buttonNames(html)).not.toContain('Use your own API keys');
    expect(html).not.toContain('data-testid="home-empty"');
    expect(buttonNames(html)).not.toContain('Connect a project');
  });

  it('on a Mac the welcome page says the code is read on this Mac, not on this PC', () => {
    const before = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = { howdunnit: { hostPlatform: () => 'darwin' } };
    try {
      const html = home('signed-out', []);
      expect(html).toContain('this Mac');
      expect(html).not.toMatch(/\bPC\b/);
    } finally {
      (globalThis as { window?: unknown }).window = before;
    }
  });

  it('with no project and the account fine, off, or still being read, is the empty home with Connect a project', () => {
    for (const v of ['ok', 'off', 'loading'] as const) {
      const html = home(v, []);
      expect(html).toContain('data-testid="home-empty"');
      expect(buttonNames(html)).toContain('Connect a project');
    }
  });

  it('signed out with projects keeps the list, says so in one banner with Sign in alone, and greys Connect with the banner as its reason', () => {
    const html = home('signed-out');
    expect(html).toContain('project-card');
    expect(blockOf(html)).toBe('signed-out');
    expect(buttonNames(html)).toEqual(expect.arrayContaining(['Sign in']));
    expect(buttonNames(html)).not.toContain('Use your own API keys');
    expect(buttonNames(html)).not.toContain('Open Settings');
    const connect = tagOf(html, 'connect-project');
    expect(connect).toMatch(/disabled/);
    const ids = /aria-describedby="([^"]*)"/.exec(connect)?.[1].split(' ') ?? [];
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(html).toContain(`id="${id}"`);
    expect(html).toMatch(
      new RegExp(
        `id="${ids.at(-1)}"[^>]*data-testid="account-banner-text"|data-testid="account-banner-text"[^>]*id="${ids.at(-1)}"`,
      ),
    );
  });

  it('draws signed out, stopped and paused as plain notes, and only an unreachable service as an alert', () => {
    for (const v of ['signed-out', 'stopped', 'paused'] as const) expect(home(v)).not.toContain('role="alert"');
    expect(home('unreachable')).toContain('role="alert"');
  });

  it('leaves Connect new project enabled in every other state', () => {
    for (const v of ['ok', 'stopped', 'paused', 'unreachable'] as const)
      expect(tagOf(home(v), 'connect-project')).not.toMatch(/disabled/);
  });

  it.each([
    ['stopped', 'Sign out'],
    ['paused', 'Try again'],
    ['unreachable', 'Try again'],
  ] as const)('%s says so in one banner with its action, and the card greys what needs answers', (v, action) => {
    const html = home(v);
    expect(blockOf(html)).toBe(v);
    expect(buttonNames(html)).toContain(action);
    expect(html.match(/data-testid="account-banner"/g)).toHaveLength(1);
    expect(tagOf(html, 'start-meeting')).toMatch(/disabled/);
  });

  it('an account that is fine shows no banner and leaves the card enabled', () => {
    const html = home('ok');
    expect(html).not.toContain('account-banner');
    expect(tagOf(html, 'start-meeting')).not.toMatch(/disabled/);
  });
});

describe('cardView with an account block', () => {
  it('greys Start, Ask and the fix with a short line, whatever the notes status says', () => {
    const v = cardView(p, ready, null, false, Date.now(), 'stopped');
    expect(v.startDisabled).toBe(true);
    expect(v.askDisabled).toBe(true);
    expect(v.keyNeeds).toBe('stopped');
  });
  it('changes nothing with no block', () => {
    expect(cardView(p, ready, null, false, Date.now(), null)).toEqual(cardView(p, ready, null, false, Date.now()));
  });
});

describe('the Ask view with the account blocked', () => {
  const ask = (account: AccountView): string =>
    renderToStaticMarkup(
      React.createElement(AskView, {
        settings: { ...DEFAULT_SETTINGS, projects: [{ id: p.id, name: p.name, path: p.path }], activeProjectId: p.id },
        onHome: noop,
        statuses: { [p.id]: ready },
        account,
      } as never),
    );
  it('shows the banner with Sign in, and the field and Ask button wait and point at the banner as the reason', () => {
    const html = ask('signed-out');
    expect(blockOf(html)).toBe('signed-out');
    expect(buttonNames(html)).toContain('Sign in');
    expect(tagOf(html, 'ask-submit')).toMatch(/disabled/);
    expect(tagOf(html, 'ask-submit')).toContain('aria-describedby="ask-account-block"');
    expect(html).toContain('id="ask-account-block"');
  });
  it('shows no account banner when the account is fine', () => {
    expect(ask('ok')).not.toContain('account-banner');
  });
});
