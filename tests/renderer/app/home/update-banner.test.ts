import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { HomeView } from '../../../../src/renderer/app/home/Home';
import {
  pressRestart,
  UpdateBannerView,
  updateSentence,
  watchUpdates,
} from '../../../../src/renderer/app/home/UpdateBanner';
import { AboutSection, AboutUpdateLine } from '../../../../src/renderer/app/settings/sections/AboutSection';
import type { UpdateStatus } from '../../../../src/shared/types';
import { homeProject, notesStatus } from '../../../helpers/home-fixtures';

const status = (over: Partial<UpdateStatus> = {}): UpdateStatus => ({
  state: 'ready',
  version: '2.0.0',
  lastCheckAt: null,
  ...over,
});
const noop = (): void => undefined;
const banner = (blocked: 'meeting' | 'preparing' | null, s: UpdateStatus | null = status()): string =>
  renderToStaticMarkup(React.createElement(UpdateBannerView, { status: s, blocked, onRestart: noop }));
const button = (html: string): string => /<button[^>]*>/.exec(html)?.[0] ?? '';

describe('the update banner', () => {
  it('is there only when an update is ready', () => {
    for (const state of ['unavailable', 'idle', 'checking', 'downloading', 'failed', 'outside-applications'] as const)
      expect(banner(null, status({ state }))).toBe('');
    expect(banner(null, null)).toBe('');
  });

  it('says so as a status, with a Restart button the keyboard reaches', () => {
    const html = banner(null);
    expect(html).toMatch(/role="status"/);
    expect(html).toMatch(/<button[^>]*>Restart<\/button>/);
    expect(button(html)).toContain('type="button"');
    expect(button(html)).not.toMatch(/disabled|tabindex="-1"/i);
  });

  it.each(['meeting', 'preparing'] as const)(
    'during %s the button is greyed, keeps focus, and points at the reason beside it',
    (blocked) => {
      const tag = button(banner(blocked));
      expect(tag).toContain('aria-disabled="true"');
      expect(tag).not.toMatch(/\sdisabled=/);
      const id = /aria-describedby="([^"]+)"/.exec(tag)?.[1];
      expect(banner(blocked)).toMatch(
        new RegExp(`id="${id}"[^>]*>[^<]*${blocked === 'meeting' ? 'meeting' : 'prepared'}`),
      );
    },
  );

  it('a press on a greyed button asks main for nothing', async () => {
    const api = { updateRestart: vi.fn(async () => ({ ok: true }) as const) };
    expect(await pressRestart(api, 'meeting')).toBeNull();
    expect(api.updateRestart).not.toHaveBeenCalled();
  });

  it('a press says why when main refuses', async () => {
    const api = { updateRestart: vi.fn(async () => ({ ok: false, reason: 'preparing' }) as const) };
    expect(await pressRestart(api, null)).toBe('preparing');
  });

  it('is drawn on Home, above the projects', () => {
    const html = renderToStaticMarkup(
      React.createElement(HomeView, {
        projects: [homeProject()],
        notes: { p1: notesStatus() },
        progress: null,
        connecting: false,
        connectError: null,
        onConnect: noop,
        onChanged: noop,
        onAsk: noop,
        onPrepare: noop,
        update: React.createElement('p', null, 'the-banner'),
      }),
    );
    expect(html.indexOf('the-banner')).toBeGreaterThan(-1);
    expect(html.indexOf('the-banner')).toBeLessThan(html.indexOf('data-testid="project-card"'));
  });
});

describe('reading the state', () => {
  it('reads at once and again on each change, and stops with its cleanup', async () => {
    let changed = noop;
    const off = vi.fn();
    const api = {
      updateStatus: vi.fn(async () => status()),
      onUpdateChanged: (cb: () => void) => ((changed = cb), off),
    };
    const seen: UpdateStatus[] = [];
    const stop = watchUpdates(api, (s) => seen.push(s));
    changed();
    await Promise.resolve();
    await Promise.resolve();
    expect(api.updateStatus).toHaveBeenCalledTimes(2);
    stop();
    expect(off).toHaveBeenCalled();
  });
});

describe('the update line in About', () => {
  const at = new Date(2026, 4, 5, 10, 30).getTime();

  it('gives the time of the last check that worked', () => {
    expect(updateSentence(status({ state: 'idle', version: null, lastCheckAt: at }))).toContain(
      new Date(at).toLocaleString(),
    );
  });

  it('names the ready version', () => {
    expect(updateSentence(status({ version: '9.8.7' }))).toContain('9.8.7');
  });

  it('says a check did not work, that the app must be in Applications, or nothing', () => {
    expect(updateSentence(status({ state: 'failed', lastCheckAt: at }))).toContain('did not work');
    expect(updateSentence(status({ state: 'outside-applications' }))).toContain('Applications');
    expect(updateSentence(status({ state: 'unavailable' }))).toBeNull();
    expect(updateSentence(status({ state: 'checking' }))).toBeNull();
    expect(updateSentence(null)).toBeNull();
    expect(renderToStaticMarkup(React.createElement(AboutUpdateLine, { status: null }))).toBe('');
  });

  it('is absent from the free build', () => {
    const html = renderToStaticMarkup(React.createElement(AboutSection, {}));
    expect(html).not.toContain('about-update');
  });
});
