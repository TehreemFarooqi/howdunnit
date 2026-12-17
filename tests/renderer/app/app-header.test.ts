import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Header } from '../../../src/renderer/app/Header';
import type { AppView } from '../../../src/shared/types';

const render = (view: AppView): string =>
  renderToStaticMarkup(
    React.createElement(Header, { view, onHome: () => undefined, onToggleSettings: () => undefined }),
  );

const settingsButton = (html: string): string => /<button[^>]*aria-label="Settings"[^>]*>/.exec(html)?.[0] ?? '';

describe('the app header', () => {
  it('offers a way back home on every view that has Settings', () => {
    for (const v of ['home', 'ask', 'settings'] as const) expect(render(v)).toContain('data-testid="go-home"');
  });

  it('has a Settings button named Settings that is pressed only in settings', () => {
    expect(settingsButton(render('home'))).toContain('aria-pressed="false"');
    expect(settingsButton(render('ask'))).toContain('aria-pressed="false"');
    expect(settingsButton(render('settings'))).toContain('aria-pressed="true"');
    expect(settingsButton(render('home'))).toContain('data-testid="open-settings"');
  });

  it('is not a control on the welcome page: the logo shows, but nothing in the header goes home', () => {
    const html = renderToStaticMarkup(
      React.createElement(Header, {
        view: 'home',
        onHome: () => undefined,
        onToggleSettings: () => undefined,
        homeAction: false,
      }),
    );
    expect(html).not.toContain('data-testid="go-home"');
    expect(html).not.toContain('<button class="app-header__home');
    expect(html).toContain('data-testid="header-logo"');
  });

  it('has no settings button during setup', () => {
    expect(render('setup')).not.toContain('open-settings');
  });
});
