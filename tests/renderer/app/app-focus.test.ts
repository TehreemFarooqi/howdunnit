import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { EmptyHome } from '../../../src/renderer/app/home/EmptyHome';
import { HomeView } from '../../../src/renderer/app/home/Home';
import { AskView } from '../../../src/renderer/app/ask/AskView';
import { Setup } from '../../../src/renderer/app/setup/Setup';
import { SettingsView } from '../../../src/renderer/app/settings/SettingsView';
import {
  afterConfirm,
  afterSheetClose,
  afterSetupMove,
  afterStopChange,
  afterViewChange,
  afterAccountBlockChange,
} from '../../../src/renderer/app/focus';
import { pollWhileVisible } from '../../../src/renderer/common/poll';
import { watchSettings } from '../../../src/renderer/app/useSettings';
import { DEFAULT_SETTINGS } from '../../../src/shared/constants';
import type { Settings } from '../../../src/shared/types';

const noop = (): void => undefined;

describe('where focus goes after a confirmed delete or remove', () => {
  it('a removal that worked goes to the connect button (the card is gone); one that failed stays on the card', () => {
    expect(afterConfirm('remove', true)).toBe('connect-project');
    expect(afterConfirm('remove', false)).toBe('menu-button');
  });
});

describe('where focus goes when Stop goes away', () => {
  it('moves to the card heading when the button that had focus is gone because the build or the read ended', () => {
    expect(afterStopChange('build', null, true)).toBe('heading');
    expect(afterStopChange('index', null, true)).toBe('heading');
  });
  it('stays where it is when the button did not have focus, when Stop only changes kind, or when there was none', () => {
    expect(afterStopChange('build', null, false)).toBe('none');
    expect(afterStopChange('index', 'build', true)).toBe('none');
    expect(afterStopChange('build', 'build', true)).toBe('none');
    expect(afterStopChange(null, null, true)).toBe('none');
    expect(afterStopChange(null, 'build', true)).toBe('none');
  });
});

describe('where focus goes when the prepare sheet closes', () => {
  it('a sheet opened from a menu item goes back to that card menu button, because the item is gone', () => {
    expect(afterSheetClose({ from: 'menu-item', openerConnected: false })).toBe('menu-button');
    expect(afterSheetClose({ from: 'menu-item', openerConnected: true })).toBe('menu-button');
  });
  it('another control goes back to itself while it exists, else to the page', () => {
    expect(afterSheetClose({ from: 'control', openerConnected: true })).toBe('opener');
    expect(afterSheetClose({ from: 'control', openerConnected: false })).toBe('page');
    expect(afterSheetClose({ from: 'none', openerConnected: false })).toBe('page');
  });
});

describe('where focus goes on a change of view', () => {
  it('moves to the heading on first load and on a change, not when nothing changed', () => {
    expect(afterViewChange(null, 'home', false)).toBe('heading');
    expect(afterViewChange(null, 'setup', false)).toBe('heading');
    expect(afterViewChange('home', 'home', false)).toBe('none');
    expect(afterViewChange('home', 'ask', false)).toBe('heading');
    expect(afterViewChange('ask', 'settings', false)).toBe('heading');
    expect(afterViewChange('setup', 'home', false)).toBe('heading');
    expect(afterViewChange('home', 'meeting', false)).toBe('heading');
    expect(afterViewChange('meeting', 'home', false)).toBe('heading');
  });
  it('a request that carries its own target keeps it', () => {
    expect(afterViewChange('home', 'settings', true)).toBe('none');
    expect(afterViewChange(null, 'settings', true)).toBe('none');
  });
});

describe('the top heading of each view takes focus', () => {
  const mark = (html: string): void =>
    expect(html).toMatch(/<h1[^>]*tabindex="-1"[^>]*data-view-heading|<h1[^>]*data-view-heading[^>]*tabindex="-1"/);
  const settings = {
    ...DEFAULT_SETTINGS,
    projects: [{ id: 'a', name: 'example', path: 'C:/a' }],
    activeProjectId: 'a',
  } as Settings;
  it('is marked in Home (empty and with cards), Ask, Setup and Settings', () => {
    mark(renderToStaticMarkup(React.createElement(EmptyHome, { onConnect: noop, connecting: false })));
    mark(
      renderToStaticMarkup(
        React.createElement(HomeView, {
          projects: [
            {
              id: 'a',
              name: 'example',
              path: 'C:/a',
              indexed: true,
              hasIndexFile: true,
              summary: null,
              active: true,
              folderExists: true,
              indexing: false,
            },
          ],
          notes: {},
          progress: null,
          connecting: false,
          connectError: null,
          onConnect: noop,
          onChanged: noop,
          onAsk: noop,
          onPrepare: noop,
        }),
      ),
    );
    mark(renderToStaticMarkup(React.createElement(AskView, { settings, onHome: noop, statuses: {} })));
    mark(
      renderToStaticMarkup(
        React.createElement(Setup, {
          settings,
          update: () => Promise.resolve(),
          onFinished: noop,
          accountListed: false,
        }),
      ),
    );
    // The welcome screen of the Store build is a view of its own: its heading takes focus too.
    mark(
      renderToStaticMarkup(
        React.createElement(Setup, {
          settings,
          update: () => Promise.resolve(),
          onFinished: noop,
          accountListed: true,
        }),
      ),
    );
    mark(
      renderToStaticMarkup(
        React.createElement(SettingsView, {
          settings,
          update: () => Promise.resolve(),
          saveError: null,
          section: 'answers',
          onSection: noop,
          sttFocus: 0,
          onSttFocused: noop,
        }),
      ),
    );
  });
});

describe('pollWhileVisible', () => {
  const fakeDoc = (hidden: boolean) => {
    const listeners = new Set<() => void>();
    return {
      hidden,
      addEventListener: (_: string, f: () => void) => void listeners.add(f),
      removeEventListener: (_: string, f: () => void) => void listeners.delete(f),
      set(h: boolean) {
        this.hidden = h;
        listeners.forEach((f) => f());
      },
      count: () => listeners.size,
    };
  };
  it('polls at once and on the interval, stops while hidden, resumes (with a read at once) on show, and cleans up', () => {
    vi.useFakeTimers();
    try {
      const doc = fakeDoc(false);
      const fn = vi.fn();
      const stop = pollWhileVisible(fn, 1500, doc);
      expect(fn).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(3000);
      expect(fn).toHaveBeenCalledTimes(3);
      doc.set(true);
      vi.advanceTimersByTime(10_000);
      expect(fn).toHaveBeenCalledTimes(3);
      doc.set(false);
      expect(fn).toHaveBeenCalledTimes(4);
      vi.advanceTimersByTime(1500);
      expect(fn).toHaveBeenCalledTimes(5);
      stop();
      vi.advanceTimersByTime(10_000);
      expect(fn).toHaveBeenCalledTimes(5);
      expect(doc.count()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it('does not start a timer while hidden at the start, and starts one on show', () => {
    vi.useFakeTimers();
    try {
      const doc = fakeDoc(true);
      const fn = vi.fn();
      const stop = pollWhileVisible(fn, 1000, doc);
      vi.advanceTimersByTime(5000);
      expect(fn).not.toHaveBeenCalled();
      doc.set(false);
      expect(fn).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1000);
      expect(fn).toHaveBeenCalledTimes(2);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('watchSettings', () => {
  it('hands the changes to the setter and returns the way to stop listening', () => {
    const off = vi.fn();
    let cb: ((s: Settings) => void) | null = null;
    const set = vi.fn();
    const stop = watchSettings(
      {
        onSettingsChanged: (f) => {
          cb = f;
          return off;
        },
      },
      set,
    );
    cb!(DEFAULT_SETTINGS);
    expect(set).toHaveBeenCalledWith(DEFAULT_SETTINGS);
    stop();
    expect(off).toHaveBeenCalledTimes(1);
  });
});

describe('where focus goes when first-run setup changes screen', () => {
  const welcome = { step: 0, panel: false };
  it('never moves on the first draw or a redraw', () => {
    expect(afterSetupMove(null, welcome)).toBe('none');
    expect(afterSetupMove(welcome, welcome)).toBe('none');
  });
  it('moves to the heading on a change of step, including back to the welcome page', () => {
    expect(afterSetupMove(welcome, { step: 1, panel: false })).toBe('heading');
    expect(afterSetupMove({ step: 1, panel: false }, welcome)).toBe('heading');
  });
  it('moves into the panel when it appears, and back to Sign in when it goes', () => {
    expect(afterSetupMove(welcome, { step: 0, panel: true })).toBe('panel');
    expect(afterSetupMove({ step: 0, panel: true }, welcome)).toBe('sign-in');
  });
});

describe('where focus goes on Ask when what the account allows changes', () => {
  it('moves to the banner when focus was lost or still on the view heading the app put it on', () => {
    expect(afterAccountBlockChange('none')).toBe('banner');
    expect(afterAccountBlockChange('heading')).toBe('banner');
  });
  it('stays on any other control the person chose', () => {
    expect(afterAccountBlockChange('other')).toBe('none');
  });
});
