import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SETTINGS_SECTIONS, settingsSectionsFor } from '../../../../src/renderer/app/settings/sections';
import { MeetingStartView } from '../../../../src/renderer/app/meeting/MeetingStart';
import {
  AUTO_ANSWER_SWITCH,
  MICROPHONE_SWITCH,
  SCREEN_SHARE_SWITCH,
} from '../../../../src/renderer/app/settings/meeting-switch-words';
import { parseShowView } from '../../../../src/renderer/app/view-state';
import { prettyAccelerator } from '../../../../src/renderer/common/accelerator';
import { Switch } from '../../../../src/renderer/common/Switch';
import { commitIfChanged, CommitRange } from '../../../../src/renderer/common/CommitRange';
import { InfoTip } from '../../../../src/renderer/common/InfoTip';
import {
  FONT_SIZE_RANGE,
  OPACITY_RANGE,
  clampFontSize,
  fontSizePatch,
  formatPercent,
  opacityPatch,
  opacityShown,
  roundOpacity,
} from '../../../../src/renderer/common/meeting-bar';
import { AppearanceSection, chooseTheme } from '../../../../src/renderer/app/settings/sections/AppearanceSection';
import {
  MeetingsSection,
  MeetingsView,
  toggleAutoAnswer,
  toggleMicrophone,
  toggleHideFromScreenShare,
} from '../../../../src/renderer/app/settings/sections/MeetingsSection';
import { MeetingBarSection } from '../../../../src/renderer/app/settings/sections/MeetingBarSection';
import { ShortcutsSection } from '../../../../src/renderer/app/settings/sections/ShortcutsSection';
import { AboutSection } from '../../../../src/renderer/app/settings/sections/AboutSection';
import { SettingsView } from '../../../../src/renderer/app/settings/SettingsView';
import { DEFAULT_SETTINGS } from '../../../../src/shared/constants';
import type { Settings } from '../../../../src/shared/types';

const base = (over: Partial<Settings> = {}): Settings => ({ ...structuredClone(DEFAULT_SETTINGS), ...over });
const noop = (): Promise<void> => Promise.resolve();
const render = (el: React.ReactElement): string => renderToStaticMarkup(el);

/** The opening tag of the element with this test id. */
const tagOf = (html: string, id: string): string =>
  new RegExp(`<[a-z]+[^>]*data-testid="${id}"[^>]*>`).exec(html)?.[0] ?? '';
const checkedOf = (html: string, id: string): string | undefined =>
  /aria-checked="(true|false)"/.exec(tagOf(html, id))?.[1];

describe('the settings sections', () => {
  it('are the seven the user can open', () => {
    expect(SETTINGS_SECTIONS.map((s) => s.id).sort()).toEqual([
      'about',
      'answers',
      'appearance',
      'meeting-bar',
      'meetings',
      'shortcuts',
      'transcription',
    ]);
  });

  it('an unknown view name is refused', () => {
    expect(parseShowView({ view: 'privacy' })).toBeNull();
  });
});

describe('Switch', () => {
  it('is a switch button with its state and a name', () => {
    const html = render(React.createElement(Switch, { checked: true, onChange: noop, label: 'Thing', testId: 't' }));
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain('aria-label="Thing"');
    expect(html).toContain('data-testid="t"');
    expect(html).not.toContain('aria-disabled');
  });

  it('a switch that cannot be used is aria-disabled, not natively disabled, so it keeps focus and its help text', () => {
    const html = render(
      React.createElement(Switch, {
        checked: true,
        onChange: noop,
        label: 'Thing',
        describedBy: 'why',
        disabled: true,
        testId: 't',
      }),
    );
    expect(html).toContain('aria-disabled="true"');
    expect(html).toContain('aria-describedby="why"');
    expect(html).not.toMatch(/\sdisabled(=|\s|>)/);
  });

  it('a press, Space and Enter do nothing while it cannot be used, and work once it can', () => {
    // Space and Enter on a button reach the same click handler, so the handler is the one place to check.
    const changes: boolean[] = [];
    const off = Switch({
      checked: false,
      onChange: (v) => changes.push(v),
      label: 'Thing',
      disabled: true,
    }) as React.ReactElement<{
      onClick: () => void;
      onKeyDown?: (e: { key: string; preventDefault: () => void }) => void;
    }>;
    off.props.onClick();
    off.props.onKeyDown?.({ key: ' ', preventDefault: () => undefined });
    off.props.onKeyDown?.({ key: 'Enter', preventDefault: () => undefined });
    expect(changes).toEqual([]);
    const on = Switch({ checked: false, onChange: (v) => changes.push(v), label: 'Thing' }) as React.ReactElement<{
      onClick: () => void;
    }>;
    on.props.onClick();
    expect(changes).toEqual([true]);
  });
});

describe('the info tip', () => {
  const html = render(React.createElement(InfoTip, { label: 'Thing', text: 'The long explanation.' }));
  it('is a button with an accessible name whose description is the tip text', () => {
    const id = /aria-describedby="([^"]+)"/.exec(html)?.[1];
    expect(id).toBeTruthy();
    expect(html).toMatch(/<button[^>]*type="button"/);
    expect(html).toContain('aria-label="More about Thing"');
    expect(html).toMatch(new RegExp(`id="${id}"[^>]*role="tooltip"|role="tooltip"[^>]*id="${id}"`));
    expect(html).toContain('The long explanation.');
  });
});

describe('the Appearance section', () => {
  const themes = ['dark', 'light', 'system'] as const;
  it('has three plain buttons in a labelled group and exactly the current one is pressed', () => {
    for (const current of themes) {
      const html = render(
        React.createElement(AppearanceSection, { settings: base({ appearance: { theme: current } }), update: noop }),
      );
      expect(html).not.toContain('role="radio');
      expect(html).not.toContain('aria-checked');
      const group = /<div[^>]*role="group"[^>]*>/.exec(html)?.[0] ?? '';
      const labelId = /aria-labelledby="([^"]+)"/.exec(group)?.[1];
      expect(labelId).toBeTruthy();
      expect(html).toContain(`id="${labelId}"`);
      expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
      expect(html.match(/aria-pressed="false"/g)).toHaveLength(2);
      for (const t of themes) {
        const pressed = /aria-pressed="(true|false)"/.exec(tagOf(html, `theme-${t}`))?.[1];
        expect(pressed, t).toBe(t === current ? 'true' : 'false');
      }
    }
  });

  it('choosing Lab white writes the theme', () => {
    const update = vi.fn(noop);
    chooseTheme(update, 'light');
    expect(update).toHaveBeenCalledWith({ appearance: { theme: 'light' } });
  });
});

describe('the Meetings section', () => {
  const on = render(
    React.createElement(MeetingsSection, {
      settings: base({ meeting: { autoAnswer: true, microphone: true, micDevice: null, hideFromScreenShare: true } }),
      update: noop,
    }),
  );
  const off = render(React.createElement(MeetingsSection, { settings: base(), update: noop }));

  it('reflects all three settings on its switches, all off by default', () => {
    for (const id of ['microphone', 'auto-answer', 'hide-from-share']) {
      expect(checkedOf(on, id), id).toBe('true');
      expect(checkedOf(off, id), id).toBe('false');
    }
  });

  it('draws each switch with the words the before-you-start screen uses', () => {
    const start = render(
      React.createElement(MeetingStartView, {
        projectName: 'payments-api',
        state: {
          step: 'ready',
          disclosure: {
            projectName: 'payments-api',
            map: [{ label: 'Kept', text: 'Nothing.' }],
            note: 'A note.',
            fingerprint: '0123456789abcdef',
            microphone: true,
            autoAnswer: false,
            hideFromScreenShare: false,
            billedBy: 'provider',
            needsKey: false,
            blocked: null,
          },
          error: null,
          busy: null,
        },
        settingsMicrophone: true,
        settingsAutoAnswer: false,
        settingsHideFromScreenShare: false,
        onNeedsKey: () => undefined,
        onBack: () => undefined,
        onMicrophone: () => undefined,
        onAutoAnswer: () => undefined,
        onHideFromScreenShare: () => undefined,
        onOpenSettings: () => undefined,
        onAgree: () => undefined,
        onRetry: () => undefined,
      }),
    );
    for (const words of [MICROPHONE_SWITCH, AUTO_ANSWER_SWITCH, SCREEN_SHARE_SWITCH]) {
      expect(start).toContain(words.label);
      expect(start).toContain(words.tip);
      expect(on).toContain(words.label);
    }
  });

  it('has no switch that is disabled: during a meeting this section is not shown at all', () => {
    expect(render(React.createElement(MeetingsView, { settings: base(), update: noop }))).not.toContain(
      'aria-disabled',
    );
  });

  it('toggling writes the meeting patch', () => {
    const update = vi.fn(noop);
    toggleMicrophone(base(), update);
    expect(update).toHaveBeenCalledWith({ meeting: { microphone: true } });
    update.mockClear();
    toggleAutoAnswer(base(), update);
    expect(update).toHaveBeenCalledWith({ meeting: { autoAnswer: true } });
    update.mockClear();
    toggleHideFromScreenShare(base(), update);
    expect(update).toHaveBeenCalledWith({ meeting: { hideFromScreenShare: true } });
  });
});

describe('the Meeting bar section', () => {
  const html = render(React.createElement(MeetingBarSection, { settings: base(), update: noop }));

  it('has an opacity range and a text size range with their bounds', () => {
    const opacity = tagOf(html, 'bar-opacity');
    expect(opacity).toContain('type="range"');
    expect(opacity).toContain('min="0.55"');
    expect(opacity).toContain('max="1"');
    expect(opacity).toContain('step="0.01"');
    const size = tagOf(html, 'bar-font-size');
    expect(size).toContain('type="range"');
    expect(size).toContain('min="8"');
    expect(size).toContain('max="32"');
    expect(size).toContain('step="1"');
  });

  it('shows a stored opacity below the minimum at the minimum, without rewriting it', () => {
    const update = vi.fn(noop);
    const low = render(
      React.createElement(MeetingBarSection, {
        settings: base({ overlay: { ...DEFAULT_SETTINGS.overlay, opacity: 0.3 } }),
        update,
      }),
    );
    expect(tagOf(low, 'bar-opacity')).toContain('value="0.55"');
    expect(update).not.toHaveBeenCalled();
  });

  it('shows the stored default opacity on the grid of whole percents', () => {
    const input = tagOf(
      render(
        React.createElement(MeetingBarSection, {
          settings: base({ overlay: { ...DEFAULT_SETTINGS.overlay, opacity: 0.78 } }),
          update: noop,
        }),
      ),
      'bar-opacity',
    );
    expect(input).toContain('value="0.78"');
    expect(input).toContain('step="0.01"');
  });

  it('maps and clamps with pure functions', () => {
    expect(opacityShown(0.3)).toBe(0.55);
    expect(opacityShown(0.78)).toBe(0.78);
    expect(opacityShown(1.4)).toBe(1);
    expect(opacityShown(Number.NaN)).toBe(1);
    expect(roundOpacity(0.7000000001)).toBe(0.7);
    expect(clampFontSize(2)).toBe(8);
    expect(clampFontSize(99)).toBe(32);
    expect(clampFontSize(13.4)).toBe(13);
  });

  it('turns a committed value into the exact settings patch', () => {
    expect(opacityPatch(0.7000000001)).toEqual({ overlay: { opacity: 0.7 } });
    expect(opacityPatch(0.2)).toEqual({ overlay: { opacity: 0.55 } });
    expect(opacityPatch(3)).toEqual({ overlay: { opacity: 1 } });
    expect(fontSizePatch(13.4)).toEqual({ overlay: { fontSize: 13 } });
    expect(fontSizePatch(99)).toEqual({ overlay: { fontSize: 32 } });
    expect(fontSizePatch(2)).toEqual({ overlay: { fontSize: 8 } });
  });

  it('the two look controls are described once, for both windows, with the same bounds the section shows', () => {
    expect(OPACITY_RANGE).toMatchObject({ testId: 'bar-opacity', min: 0.55, max: 1, step: 0.01 });
    expect(FONT_SIZE_RANGE).toMatchObject({ testId: 'bar-font-size', min: 8, max: 32, step: 1 });
  });
});

describe('CommitRange', () => {
  it('commits once on release, never on each change', () => {
    const onCommit = vi.fn();
    expect(commitIfChanged(0.6, 0.6, 0.6, onCommit)).toBe(false);
    expect(onCommit).not.toHaveBeenCalled();
    expect(commitIfChanged(0.7, 0.6, 0.6, onCommit)).toBe(true);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(0.7);
  });

  it('a stored value below the minimum is rewritten on any release, the minimum included', () => {
    const onCommit = vi.fn();
    expect(commitIfChanged(0.55, 0.55, 0.2, onCommit)).toBe(true);
    expect(onCommit).toHaveBeenLastCalledWith(0.55);
    expect(commitIfChanged(0.7, 0.55, 0.2, onCommit)).toBe(true);
    expect(onCommit).toHaveBeenLastCalledWith(0.7);
    onCommit.mockClear();
    expect(commitIfChanged(0.55, 0.55, 0.55, onCommit)).toBe(false);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('renders a native range with its bounds, a label tied to it and the value as text beside it', () => {
    const html = render(
      React.createElement(CommitRange, {
        value: 0.78,
        min: 0.55,
        max: 1,
        step: 0.01,
        onCommit: () => undefined,
        label: 'Opacity',
        testId: 'r',
        format: formatPercent,
      }),
    );
    expect(html).toContain('type="range"');
    const forId = /<label[^>]*for="([^"]+)"[^>]*>Opacity<\/label>/.exec(html)?.[1];
    expect(forId).toBeTruthy();
    expect(html).toMatch(new RegExp(`<input[^>]*id="${forId}"`));
    expect(html).toContain(formatPercent(0.78));
  });
});

describe('the Shortcuts section', () => {
  it('shows the stored accelerators in kbd elements', () => {
    const html = render(React.createElement(ShortcutsSection, { settings: base() }));
    for (const accelerator of Object.values(base().hotkeys))
      expect(html).toContain(`<kbd class="hd-kbd">${prettyAccelerator(accelerator)}</kbd>`);
    const s = base();
    s.hotkeys.toggleVisibility = 'CommandOrControl+Alt+B';
    expect(render(React.createElement(ShortcutsSection, { settings: s }))).toContain(
      '<kbd class="hd-kbd">Ctrl+Alt+B</kbd>',
    );
  });

  it('formats accelerators', () => {
    expect(prettyAccelerator('CommandOrControl+Shift+H')).toBe('Ctrl+Shift+H');
  });
});

describe('the About section', () => {
  it('states the licence and points to the third-party notices', () => {
    const html = render(React.createElement(AboutSection, {}));
    expect(html).toContain('MIT');
    expect(html).toContain('third-party notices');
  });
});

describe('the Settings view', () => {
  const view = (
    section: Parameters<typeof SettingsView>[0]['section'],
    over: Partial<Parameters<typeof SettingsView>[0]> = {},
  ): string =>
    render(
      React.createElement(SettingsView, {
        settings: base(),
        update: noop,
        saveError: null,
        section,
        onSection: () => undefined,
        sttFocus: 0,
        onSttFocused: () => undefined,
        ...over,
      }),
    );

  it("during a meeting shows only what can change in it: the bar's look and automatic answers", () => {
    for (const asked of ['answers', 'meetings', 'meeting-bar', 'about'] as const) {
      const html = view(asked, { inMeeting: true });
      const nav = /<nav[^>]*aria-label="Settings sections"[^>]*>([\s\S]*?)<\/nav>/.exec(html)![1];
      expect(nav.match(/<button/g), asked).toHaveLength(1);
      expect(nav).toContain('data-testid="settings-nav-meeting-bar"');
      expect(html).toContain('data-testid="settings-meeting-bar"');
      for (const other of [
        'settings-answers',
        'settings-meetings',
        'settings-transcription',
        'settings-appearance',
        'settings-shortcuts',
        'settings-about',
      ])
        expect(html, other).not.toContain(`data-testid="${other}"`);
      expect(html).toContain('data-testid="bar-opacity"');
      expect(html).toContain('data-testid="bar-font-size"');
      expect(tagOf(html, 'auto-answer')).toContain('role="switch"');
      for (const id of ['microphone', 'hide-from-share']) expect(html, id).not.toContain(`data-testid="${id}"`);
    }
    expect(settingsSectionsFor(true).map((s) => s.id)).toEqual(['meeting-bar']);
    expect(settingsSectionsFor(false)).toEqual(SETTINGS_SECTIONS);
  });

  it('outside a meeting the Meeting bar section has no automatic-answer switch: it is in Meetings', () => {
    expect(view('meeting-bar')).not.toContain('data-testid="auto-answer"');
    expect(view('meetings')).toContain('data-testid="auto-answer"');
  });

  it('has a nav button for every section and marks the open one', () => {
    const html = view('meeting-bar');
    const nav = /<nav[^>]*aria-label="Settings sections"[^>]*>([\s\S]*?)<\/nav>/.exec(html);
    expect(nav).not.toBeNull();
    expect(nav?.[1].match(/<button/g)).toHaveLength(SETTINGS_SECTIONS.length);
    for (const s of SETTINGS_SECTIONS) expect(html).toContain(`data-testid="settings-nav-${s.id}"`);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(tagOf(html, 'settings-nav-meeting-bar')).toContain('aria-current="page"');
  });

  it('shows the section that was asked for', () => {
    expect(view('meeting-bar')).toContain('bar-opacity');
    expect(view('appearance')).toContain('theme-light');
    expect(view('transcription')).toContain('stt-provider');
    expect(view('meetings')).toContain('data-testid="microphone"');
    expect(view('shortcuts')).toContain('hd-kbd');
    expect(view('about')).toContain('data-testid="settings-about"');
    expect(view('answers')).toContain('llm-provider');
  });

  it('shows a save error as an alert, and none without one', () => {
    const html = view('answers', { saveError: 'Setting not saved: nope' });
    expect(html).toMatch(/role="alert"[^>]*>Setting not saved: nope</);
    expect(view('answers')).not.toContain('role="alert"');
  });
});
