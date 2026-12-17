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

describe('Home with the account as the answers provider', () => {
  it('signed out with no project is the welcome page, with no Connect a project', () => {
    const html = home('signed-out', []);
    expect(html).toContain('Create account');
    expect(html).toContain('Use your own API keys');
    expect(html).not.toContain('Connect a project');
    expect(html).not.toContain('You haven&#x27;t dunnit yet');
  });

  it('with no project and the account fine, or off, is the empty home', () => {
    for (const v of ['ok', 'off'] as const) expect(home(v, [])).toContain('Connect a project');
  });

  it('draws nothing for the empty home until the account has been read', () => {
    expect(home('loading', [])).toBe('');
  });

  it('signed out with projects keeps the list and says so, with Sign in and the own-keys link', () => {
    const html = home('signed-out');
    expect(html).toContain('project-card');
    expect(html).toContain('You&#x27;re signed out of Howdunnit.');
    expect(html).toContain('>Sign in<');
    expect(html).toContain('Use your own API keys');
    expect(html).not.toContain('Open Settings');
    expect(html).toMatch(/<button[^>]*data-testid="connect-project"[^>]*disabled/);
  });

  it.each([
    ['stopped', 'Your Howdunnit account is stopped.', 'Use your own API keys'],
    ['paused', 'Answers through Howdunnit are paused for now.', 'Try again'],
    ['unreachable', 'Howdunnit can&#x27;t be reached. Check your connection.', 'Try again'],
  ] as const)('%s says so in one banner with its action, and the card greys what needs answers', (v, text, action) => {
    const html = home(v);
    expect(html).toContain(text);
    expect(html).toContain(action);
    expect(html.match(/data-testid="account-banner"/g)).toHaveLength(1);
    expect(html).toMatch(/<button[^>]*data-testid="start-meeting"[^>]*disabled/);
  });

  it('an account that is fine shows no banner and leaves the card enabled', () => {
    const html = home('ok');
    expect(html).not.toContain('account-banner');
    expect(html).not.toMatch(/<button[^>]*data-testid="start-meeting"[^>]*disabled/);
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
  it('shows the banner and waits on the field', () => {
    const html = ask('signed-out');
    expect(html).toContain('You&#x27;re signed out of Howdunnit.');
    expect(html).toContain('>Sign in<');
  });
  it('shows no account banner when the account is fine', () => {
    expect(ask('ok')).not.toContain('account-banner');
  });
});
