import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { KeyBannerView } from '../../../src/renderer/app/settings/sections/TranscriptionSection';
import {
  askBoxKey,
  askPresence,
  askProjectId,
  effectiveView,
  initialView,
  parseShowView,
  pendingSttFocus,
  routeStartMeeting,
  viewReducer,
  type ViewAction,
} from '../../../src/renderer/app/view-state';

describe('the main window view state', () => {
  it('starts on setup until setupDone, then on home, with the answers section', () => {
    expect(initialView(false).view).toBe('setup');
    expect(initialView(true).view).toBe('home');
    expect(initialView(true).section).toBe('answers');
    expect(initialView(true).sttFocus).toBe(0);
  });

  it('toggles settings and returns to the view it left', () => {
    let s = viewReducer(initialView(true), { type: 'go', view: 'ask' });
    expect(s.view).toBe('ask');
    s = viewReducer(s, { type: 'toggle-settings' });
    expect(s.view).toBe('settings');
    expect(s.previous).toBe('ask');
    s = viewReducer(s, { type: 'toggle-settings' });
    expect(s.view).toBe('ask');
  });

  it('go to settings does not overwrite the view to return to', () => {
    let s = viewReducer(initialView(true), { type: 'go', view: 'ask' });
    s = viewReducer(s, { type: 'go', view: 'settings', section: 'appearance' });
    expect(s.previous).toBe('ask');
    expect(s.section).toBe('appearance');
  });

  it('show applies the view and section and counts the key focus once', () => {
    const s = viewReducer(initialView(true), {
      type: 'show',
      request: { view: 'settings', section: 'transcription', focus: 'stt-key' },
    });
    expect(s.view).toBe('settings');
    expect(s.section).toBe('transcription');
    expect(s.sttFocus).toBe(1);
  });

  it('show without a section leaves the section alone', () => {
    const a = viewReducer(initialView(true), { type: 'go', view: 'settings', section: 'appearance' });
    const b = viewReducer(a, { type: 'show', request: { view: 'ask' } });
    expect(b.view).toBe('ask');
    expect(b.section).toBe('appearance');
    expect(b.sttFocus).toBe(0);
  });

  it('shows setup whenever the user is not setupDone, and keeps the stored state for later', () => {
    const stored = viewReducer(initialView(false), { type: 'show', request: { view: 'ask' } });
    expect(stored.view).toBe('ask');
    expect(effectiveView(stored, false)).toBe('setup');
    expect(effectiveView({ ...initialView(true), view: 'home' }, false)).toBe('setup');
    expect(effectiveView(stored, true)).toBe('ask');
  });

  it('an setupDone user is never left on setup', () => {
    expect(effectiveView(initialView(false), true)).toBe('home');
  });

  it('finish-setup goes to home', () => {
    expect(viewReducer(initialView(false), { type: 'finish-setup' }).view).toBe('home');
  });

  it('toggle-settings from setup remembers home', () => {
    const s = viewReducer(initialView(false), { type: 'toggle-settings' });
    expect(s.view).toBe('settings');
    expect(s.previous).toBe('home');
  });
});

describe('the meeting view', () => {
  it('is reached by go, is remembered for the settings toggle, and the header can leave it', () => {
    let s = viewReducer(initialView(true), { type: 'go', view: 'meeting' });
    expect(s.view).toBe('meeting');
    expect(effectiveView(s, true)).toBe('meeting');
    s = viewReducer(s, { type: 'toggle-settings' });
    expect(s.view).toBe('settings');
    expect(s.previous).toBe('meeting');
    s = viewReducer(s, { type: 'toggle-settings' });
    expect(s.view).toBe('meeting');
    s = viewReducer(s, { type: 'go', view: 'home' });
    expect(s.view).toBe('home');
  });

  it('is never shown to someone who has not finished setup', () => {
    expect(effectiveView(viewReducer(initialView(true), { type: 'go', view: 'meeting' }), false)).toBe('setup');
  });
});

describe('parseShowView', () => {
  it('accepts the three views, a section and the key focus', () => {
    expect(parseShowView({ view: 'home' })).toEqual({ view: 'home' });
    expect(parseShowView({ view: 'ask' })).toEqual({ view: 'ask' });
    expect(parseShowView({ view: 'settings', section: 'transcription', focus: 'stt-key' })).toEqual({
      view: 'settings',
      section: 'transcription',
      focus: 'stt-key',
    });
  });

  it('refuses anything else', () => {
    expect(parseShowView({ view: 'setup' })).toBeNull();
    expect(parseShowView({ view: 'home', extra: 1 })).toBeNull();
    expect(parseShowView({ view: 'settings', section: 'nope' })).toBeNull();
    expect(parseShowView(null)).toBeNull();
    expect(parseShowView('home')).toBeNull();
    expect(parseShowView({ view: 'home', focus: 'other' })).toBeNull();
    expect(parseShowView([])).toBeNull();
  });

  it('never accepts the meeting view from main: only the card opens it', () => {
    expect(parseShowView({ view: 'meeting' })).toBeNull();
    expect(parseShowView({ view: 'meeting', section: 'answers' })).toBeNull();
    expect(parseShowView({ view: 'unknown' })).toBeNull();
  });
});

describe('the one-shot key focus and finishing setup', () => {
  it('fires once per request, not on a later visit, and again for a new request', () => {
    let s = viewReducer(initialView(true), { type: 'show', request: { view: 'settings', focus: 'stt-key' } });
    expect(pendingSttFocus(s)).toBe(1);
    s = viewReducer(s, { type: 'stt-focus-done', upTo: pendingSttFocus(s) });
    expect(pendingSttFocus(s)).toBe(0);
    s = viewReducer(s, { type: 'go', view: 'home' });
    s = viewReducer(s, { type: 'toggle-settings' });
    expect(s.view).toBe('settings');
    expect(pendingSttFocus(s)).toBe(0);
    s = viewReducer(s, { type: 'show', request: { view: 'settings', focus: 'stt-key' } });
    expect(pendingSttFocus(s)).toBe(2);
  });

  it('finishing setup lands on home even after a request for another view, and drops a pending focus', () => {
    let s = viewReducer(initialView(false), { type: 'show', request: { view: 'settings', focus: 'stt-key' } });
    s = viewReducer(s, { type: 'finish-setup' });
    expect(s.view).toBe('home');
    expect(s.previous).toBe('home');
    expect(pendingSttFocus(s)).toBe(0);
  });

  it('after finishing, the shell shows home with no key focus left, even if a settings view was pending', () => {
    let s = viewReducer(initialView(false), { type: 'show', request: { view: 'settings', focus: 'stt-key' } });
    s = viewReducer(s, { type: 'finish-setup' });
    expect(effectiveView(s, true)).toBe('home');
    expect(pendingSttFocus(s)).toBe(0);
  });
});

describe('the Ask view stays mounted once shown', () => {
  it('is not mounted until the Ask view has been shown', () => {
    expect(askPresence(false, 'home')).toEqual({ shown: false, mounted: false, visible: false });
    expect(askPresence(false, 'settings')).toEqual({ shown: false, mounted: false, visible: false });
    expect(askPresence(false, 'setup')).toEqual({ shown: false, mounted: false, visible: false });
  });
  it('follows a sequence of view changes: shown, left (mounted and hidden), shown again (visible)', () => {
    let shown = false;
    const seen: Array<[string, boolean, boolean]> = [];
    for (const view of ['home', 'ask', 'settings', 'home', 'ask'] as const) {
      const p = askPresence(shown, view);
      shown = p.shown;
      seen.push([view, p.mounted, p.visible]);
    }
    expect(seen).toEqual([
      ['home', false, false],
      ['ask', true, true],
      ['settings', true, false],
      ['home', true, false],
      ['ask', true, true],
    ]);
  });
  it('keys the ask box by the project, so another project starts clean', () => {
    expect(askBoxKey('a')).toBe('a');
    expect(askBoxKey('a')).not.toBe(askBoxKey('b'));
    expect(askBoxKey(null)).toBe('none');
  });
  it('keys the ask box by the account block too, so a refused answer does not outlast the state it was about', () => {
    expect(askBoxKey('a', 'signed-out')).not.toBe(askBoxKey('a', null));
    expect(askBoxKey('a', 'signed-out')).not.toBe(askBoxKey('a', 'stopped'));
    expect(askBoxKey('a', null)).toBe(askBoxKey('a'));
  });
});

describe('which project the Ask view shows', () => {
  const projects = [{ id: 'a' }, { id: 'b' }];
  it('opened from a card before the settings event has arrived: that card, not the old active one', () => {
    expect(askProjectId(projects, 'a', 'b')).toBe('b');
  });
  it('opened from a card after the settings event: still that card', () => {
    expect(askProjectId(projects, 'b', 'b')).toBe('b');
  });
  it('opened with no project (the header or the shortcut): the active project', () => {
    expect(askProjectId(projects, 'a', null)).toBe('a');
    expect(askProjectId(projects, null, null)).toBeNull();
  });
  it('a project that has gone is not shown: the active project is used', () => {
    expect(askProjectId(projects, 'a', 'gone')).toBe('a');
  });
  it('the view state carries the project from a card, and a route without one clears it', () => {
    expect(initialView(true).askProjectId).toBeNull();
    let s = viewReducer(initialView(true), { type: 'ask-project', projectId: 'b' });
    expect(s).toMatchObject({ view: 'ask', previous: 'ask', askProjectId: 'b' });
    s = viewReducer(s, { type: 'toggle-settings' });
    expect(s.askProjectId).toBe('b');
    s = viewReducer(s, { type: 'go', view: 'home' });
    s = viewReducer(s, { type: 'go', view: 'ask' });
    expect(s.askProjectId).toBeNull();
    s = viewReducer(viewReducer(s, { type: 'ask-project', projectId: 'b' }), {
      type: 'show',
      request: { view: 'ask' },
    });
    expect(s.askProjectId).toBeNull();
  });
});

describe('Start meeting with no transcription key', () => {
  const project = { id: 'p1', name: 'payments-api' };
  const route = async (answer: { needsKey: boolean } | Error): Promise<ViewAction[]> => {
    const seen: ViewAction[] = [];
    const meetingDisclosure = vi.fn(async (_id: string) => {
      if (answer instanceof Error) throw answer;
      return answer;
    });
    await routeStartMeeting({ meetingDisclosure }, project, (a) => seen.push(a));
    expect(meetingDisclosure).toHaveBeenCalledWith('p1');
    return seen;
  };

  it('with a key stored it opens the before-you-start screen for the project', async () => {
    expect(await route({ needsKey: false })).toEqual([
      { type: 'start-meeting', project: 'payments-api', projectId: 'p1' },
    ]);
  });

  it('with no key stored it opens Settings, Transcription, with a banner for the project', async () => {
    expect(await route({ needsKey: true })).toEqual([
      { type: 'start-meeting-needs-key', project: 'payments-api', projectId: 'p1' },
    ]);
  });

  it('a failed read opens the screen, which reads the words itself and says what went wrong', async () => {
    expect(await route(new Error('boom'))).toEqual([
      { type: 'start-meeting', project: 'payments-api', projectId: 'p1' },
    ]);
  });

  it('opens Settings at Transcription with the banner, remembering where to return', () => {
    const s = viewReducer(initialView(true), {
      type: 'start-meeting-needs-key',
      project: 'payments-api',
      projectId: 'p1',
    });
    expect(s).toMatchObject({
      view: 'settings',
      previous: 'home',
      section: 'transcription',
      keyBanner: { project: 'payments-api', projectId: 'p1', added: false },
    });
  });

  it('a good test turns the banner into the added line, and Back to the meeting opens the screen for the same project', () => {
    let s = viewReducer(initialView(true), {
      type: 'start-meeting-needs-key',
      project: 'payments-api',
      projectId: 'p1',
    });
    s = viewReducer(s, { type: 'key-tested' });
    expect(s.keyBanner).toEqual({ project: 'payments-api', projectId: 'p1', added: true });
    s = viewReducer(s, { type: 'back-to-meeting' });
    expect(s).toMatchObject({
      view: 'meeting',
      meetingProject: 'payments-api',
      meetingProjectId: 'p1',
      keyBanner: null,
    });
  });

  it('a test with no banner does nothing, and Back to the meeting without one stays put', () => {
    const s = initialView(true);
    expect(viewReducer(s, { type: 'key-tested' })).toBe(s);
    expect(viewReducer(s, { type: 'back-to-meeting' })).toBe(s);
  });

  it('leaving Settings any other way drops the banner and starts nothing', () => {
    const open = viewReducer(initialView(true), {
      type: 'start-meeting-needs-key',
      project: 'payments-api',
      projectId: 'p1',
    });
    for (const a of [
      { type: 'go', view: 'home' },
      { type: 'toggle-settings' },
      { type: 'ask-project', projectId: 'p1' },
      { type: 'show', request: { view: 'home' } },
    ] as ViewAction[]) {
      const s = viewReducer(open, a);
      expect(s.keyBanner, a.type).toBeNull();
      expect(s.view).not.toBe('meeting');
    }
    // Moving between settings sections keeps it.
    expect(viewReducer(open, { type: 'go', view: 'settings', section: 'answers' }).keyBanner).not.toBeNull();
  });

  it('the screen with the key removed sends the same action as the card', () => {
    const s = viewReducer(
      viewReducer(initialView(true), { type: 'start-meeting', project: 'payments-api', projectId: 'p1' }),
      { type: 'start-meeting-needs-key', project: 'payments-api', projectId: 'p1' },
    );
    expect(s).toMatchObject({ view: 'settings', previous: 'meeting', section: 'transcription' });
  });

  it('the banner says what to do and for which project, then that the key was added with the way back', () => {
    const before = renderToStaticMarkup(
      React.createElement(KeyBannerView, {
        banner: { project: 'payments-api', projectId: 'p1', added: false },
        sttName: 'Deepgram',
        onBack: () => undefined,
      }),
    );
    expect(before).toContain('Deepgram');
    expect(before).toContain('payments-api');
    expect(before).not.toContain('data-testid="key-banner-back"');
    const after = renderToStaticMarkup(
      React.createElement(KeyBannerView, {
        banner: { project: 'payments-api', projectId: 'p1', added: true },
        sttName: 'Deepgram',
        onBack: () => undefined,
      }),
    );
    expect(after).toContain('Deepgram');
    expect(after).toMatch(/<button[^>]*data-testid="key-banner-back"/);
  });

  it('asks for the test, not for the key, once the key is saved', () => {
    const html = renderToStaticMarkup(
      React.createElement(KeyBannerView, {
        banner: { project: 'payments-api', projectId: 'p1', added: false },
        sttName: 'Deepgram',
        saved: true,
        onBack: () => undefined,
      }),
    );
    expect(html).toContain('Test connection');
    expect(html).not.toContain('Add a Deepgram key');
    expect(html).toContain('payments-api');
  });

  it('a project name with markup is shown as text', () => {
    const html = renderToStaticMarkup(
      React.createElement(KeyBannerView, {
        banner: { project: '<b>x</b>', projectId: 'p1', added: false },
        sttName: 'Deepgram',
        onBack: () => undefined,
      }),
    );
    expect(html).toContain('for &lt;b&gt;x&lt;/b&gt;');
  });
});
