import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { HeardTurn, MeetingStatus, Settings } from '../../../../src/shared/types';
import { initialAsk, STATUS_WORKING, type AskState } from '../../../../src/renderer/common/ask-state';
import { FONT_MAX, FONT_MIN, OPACITY_MAX, OPACITY_MIN } from '../../../../src/renderer/common/meeting-bar';
import { MIC_UNAVAILABLE_NOTICE, PC_UNAVAILABLE_NOTICE } from '../../../../src/shared/audio';
import { barView, cardQuestion, type BarInput } from '../../../../src/renderer/overlay/bar-view';
import { autoLine, AUTO_PAUSED_LINE } from '../../../../src/renderer/overlay/status';
import { AnswerCard } from '../../../../src/renderer/overlay/components/AnswerCard';
import { Bar, BarNotes, type BarProps } from '../../../../src/renderer/overlay/components/Bar';
import { Tile } from '../../../../src/renderer/overlay/components/Tile';
import { BarMenu, type BarMenuProps } from '../../../../src/renderer/overlay/components/BarMenu';

const noop = (): void => undefined;
const turn = (index: number, speaker: 'you' | 'others', text: string, final = true): HeardTurn => ({
  index,
  speaker,
  endedAt: final ? index : null,
  text,
  final,
});
const settings = (over: Partial<Settings['meeting']> = {}, opacity = 0.78): Settings =>
  ({
    activeProjectId: 'p1',
    meeting: { microphone: true, autoAnswer: true, ...over },
    overlay: { opacity, fontSize: 13 },
  }) as Settings;
const listening: MeetingStatus = {
  state: 'listening',
  meetingId: 1,
  projectId: 'p1',
  microphone: true,
  autoAnswer: true,
  pcOn: true,
  pcUnavailable: false,
  micOn: true,
  micUnavailable: false,
};
const input = (over: Partial<BarInput> = {}): BarInput => ({
  meeting: listening,
  notices: [],
  failed: { pc: false, mic: false },
  turns: [],
  settings: settings(),
  level: 0,
  autoPaused: false,
  expanded: false,
  answering: false,
  ownMeetingSeen: true,
  ...over,
});
const barHtml = (inputOver: Partial<BarInput> = {}, props: Partial<BarProps> = {}): string => {
  const i = input(inputOver);
  return renderToStaticMarkup(
    React.createElement(Bar, {
      view: barView(i),
      elapsed: '12:40',
      accelerator: 'Ctrl+Shift+Space',
      expanded: i.expanded,
      menuOpen: false,
      typing: false,
      question: '',
      answering: false,
      onToggleExpanded: noop,
      onMenu: noop,
      onCollapse: noop,
      collapseKey: 'Ctrl+Shift+\\',
      onAnswer: noop,
      onAskToggle: noop,
      onQuestion: noop,
      onSubmit: noop,
      onCloseInput: noop,
      onEnd: noop,
      onGoOn: noop,
      devicePanel: null,
      onSource: noop,
      onDevicePanel: noop,
      ...props,
    }),
  );
};
const menuProps = (over: Partial<BarMenuProps> = {}): BarMenuProps => ({
  autoOn: true,
  opacity: 0.78,
  fontSize: 13,
  onAuto: noop,
  onOpacity: noop,
  onFontSize: noop,
  onOpenMain: noop,
  onEnd: noop,
  onClose: noop,
  ...over,
});
/** The opening tag of the element with this test id. */
const tag = (html: string, id: string): string =>
  new RegExp(`<[a-z]+[^>]*data-testid="${id}"[^>]*>`).exec(html)?.[0] ?? '';
const has = (html: string, id: string): boolean => tag(html, id) !== '';
const isDisabled = (html: string, id: string): boolean => /\sdisabled(=|\s|>)/.test(tag(html, id));
const textOf = (html: string, id: string): string =>
  new RegExp(`data-testid="${id}"[^>]*>([^<]*)<`).exec(html)?.[1] ?? '';
const lit = (html: string): number => (html.match(/bar-level__block is-lit/g) ?? []).length;

describe('the bar while listening', () => {
  const html = barHtml({ turns: [turn(0, 'others', 'So how does the retry know when to back off?')], level: 2 });

  it('shows the state in words, the time, and what the other side said, by speaker', () => {
    expect(has(html, 'bar')).toBe(true);
    expect(textOf(html, 'meeting-status')).toBe('Listening');
    expect(textOf(html, 'meeting-elapsed')).toBe('12:40');
    expect(tag(html, 'turn')).toContain('data-speaker="others"');
    expect(html).toContain('So how does the retry know when to back off?');
  });

  it('draws the meter lit up to the level, hidden from screen readers', () => {
    expect(tag(html, 'bar-level')).toContain('aria-hidden="true"');
    expect(lit(html)).toBe(2);
  });

  it('offers Answer with its shortcut beside it, Ask and End', () => {
    expect(textOf(html, 'ask-heard')).toBe('Answer');
    expect(textOf(html, 'answer-accelerator')).toBe('Ctrl+Shift+Space');
    expect(textOf(html, 'ask-open')).toBe('Ask');
    expect(textOf(html, 'meeting-stop')).toBe('End');
    expect(isDisabled(html, 'ask-heard')).toBe(false);
    expect(isDisabled(html, 'ask-open')).toBe(false);
  });

  it('names the menu button and the two audio controls and their menu buttons, with the name as the tooltip', () => {
    expect(tag(html, 'bar-menu')).toContain('aria-label="Meeting menu"');
    for (const [id, name] of [
      ['pc-control', 'Switch PC audio off'],
      ['mic-control', 'Switch microphone off'],
      ['pc-menu-button', 'PC audio device'],
      ['mic-menu-button', 'Choose microphone'],
    ]) {
      expect(tag(html, id)).toContain(`aria-label="${name}"`);
      expect(tag(html, id)).toContain(`title="${name}"`);
    }
  });

  it('names the expand control and shows the typed field only when asked', () => {
    expect(tag(html, 'heard-expand')).toContain('aria-label=');
    expect(has(html, 'ask-input')).toBe(false);
    const typing = barHtml({}, { typing: true, question: 'Who owns the queue?' });
    expect(has(typing, 'ask-input')).toBe(true);
    expect(tag(typing, 'ask-input')).toContain('value="Who owns the queue?"');
    expect(tag(typing, 'ask-submit')).toContain('aria-label="Send question"');
    expect(isDisabled(typing, 'ask-submit')).toBe(false);
    // The field has a visible label that names it.
    const id = /id="([^"]+)"/.exec(tag(typing, 'ask-input'))?.[1];
    expect(typing).toMatch(new RegExp(`<label[^>]*for="${id}"`));
  });

  it('keeps Send disabled while the question is empty or an answer is being written', () => {
    expect(isDisabled(barHtml({}, { typing: true, question: '   ' }), 'ask-submit')).toBe(true);
    expect(
      isDisabled(barHtml({}, { typing: true, question: 'Who owns the queue?', answering: true }), 'ask-submit'),
    ).toBe(true);
  });

  it('reports each control by its state, and the microphone is switchable whatever it started as', () => {
    expect(barHtml({ meeting: { ...listening, micOn: false } })).toMatch(
      /data-testid="mic-control" data-state="off" aria-label="Switch microphone on"/,
    );
    expect(barHtml({ meeting: { ...listening, pcUnavailable: true } })).toMatch(
      /data-testid="pc-control" data-state="unavailable" aria-label="Try PC audio again"/,
    );
    expect(isDisabled(barHtml({ meeting: { ...listening, micOn: false } }), 'mic-control')).toBe(false);
    expect(isDisabled(barHtml({ meeting: { state: 'starting', meetingId: 1 } }), 'pc-control')).toBe(true);
  });
});

describe('what a screen reader is told', () => {
  it('the state word is a status; the heard row is not a live region', () => {
    const html = barHtml({ turns: [turn(0, 'others', 'hello there')] });
    expect(tag(html, 'meeting-status')).toContain('role="status"');
    const heard = html.slice(html.indexOf('data-testid="heard"'), html.indexOf('data-testid="heard-expand"'));
    expect(heard).not.toMatch(/aria-live|role="(status|alert|log)"/);
  });
  it('the controls are disabled until the meeting listens', () => {
    const none = barHtml({ meeting: { state: 'idle' } });
    expect(isDisabled(none, 'mic-control')).toBe(true);
    expect(barHtml()).toMatch(/data-testid="mic-control" data-state="on"/);
    expect(isDisabled(barHtml(), 'mic-control')).toBe(false);
  });
});

describe('the heard row shows the end of a long turn', () => {
  const long = 'and then the retry backs off exponentially until the very last words that were just said';
  it('keeps who spoke apart from the words, and shows all the words', () => {
    const html = barHtml({ turns: [turn(0, 'others', long)] });
    expect(tag(html, 'turn')).toContain('data-speaker="others"');
    expect(html).toContain(long);
  });
  it('an interim turn is marked as one, and the expanded view says so to assistive technology', () => {
    expect(barHtml({ turns: [turn(0, 'you', 'half a sen', false)] })).toMatch(/class="bar-turn is-interim"/);
    expect(barHtml({ turns: [turn(0, 'you', 'x')] })).not.toContain('is-interim');
    expect(tag(barHtml({ turns: [turn(0, 'you', 'x')], expanded: true }), 'heard-expand')).toContain(
      'aria-expanded="true"',
    );
  });
});

describe('the bar while connecting and with nothing heard', () => {
  const html = barHtml({ meeting: { state: 'starting', meetingId: 1, microphone: true, autoAnswer: true }, level: 3 });
  it('is not listening, keeps the meter dark, and turns Answer and Ask off', () => {
    expect(textOf(html, 'meeting-status')).not.toBe('Listening');
    expect(has(html, 'turn')).toBe(false);
    expect(html).not.toContain('is-lit');
    expect(isDisabled(html, 'ask-heard')).toBe(true);
    // Ask waits for the meeting like Answer: a typed field would take the focus before the meeting is on.
    expect(isDisabled(html, 'ask-open')).toBe(true);
    expect(has(html, 'meeting-stop')).toBe(true);
  });
});

describe('the heard lines', () => {
  const turns = [
    turn(0, 'others', 'first line'),
    turn(1, 'you', 'second line'),
    turn(2, 'others', 'third line', false),
  ];
  it('collapsed shows the latest turn only; expanded shows what main sent, with who said each', () => {
    const one = barHtml({ turns });
    expect(one.match(/data-testid="turn"/g)).toHaveLength(1);
    expect(one).toContain('third line');
    expect(one).not.toContain('first line');
    expect(tag(one, 'heard-expand')).toContain('aria-expanded="false"');
    const all = barHtml({ turns, expanded: true });
    expect(all.match(/data-testid="turn"/g)).toHaveLength(3);
    expect(all).toMatch(/data-speaker="you"[^>]*>.*second line/s);
    expect(tag(all, 'heard-expand')).toContain('aria-expanded="true"');
    expect(tag(all, 'heard-expand')).not.toBe(tag(one, 'heard-expand'));
  });
  it('escapes what was heard', () => {
    const html = barHtml({ turns: [turn(0, 'others', '<img src=x onerror=alert(1)>')] });
    expect(html).not.toContain('<img');
  });
});

describe('the lines under the bar', () => {
  const notes = (over: Partial<BarInput>): string =>
    renderToStaticMarkup(React.createElement(BarNotes, { view: barView(input(over)) }));
  it('shows the automatic-answer line in its three forms, which differ from each other', () => {
    const on = textOf(notes({}), 'auto-state');
    const off = textOf(notes({ settings: settings({ autoAnswer: false }) }), 'auto-state');
    const paused = textOf(notes({ autoPaused: true }), 'auto-state');
    expect(on).toBe(autoLine(true, false));
    expect(off).toBe(autoLine(false, false));
    expect(paused).toBe(AUTO_PAUSED_LINE);
    expect(new Set([on, off, paused]).size).toBe(3);
  });
  it('follows the setting, whatever the meeting started with, and shows a pause only while the setting is on', () => {
    expect(textOf(notes({ meeting: { ...listening, autoAnswer: false } }), 'auto-state')).toBe(autoLine(true, false));
    expect(textOf(notes({ settings: settings({ autoAnswer: false }), autoPaused: true }), 'auto-state')).toBe(
      autoLine(false, false),
    );
  });
  it('shows a line for each unavailable source, the PC audio first, and none otherwise', () => {
    expect(textOf(notes({ notices: ['mic-unavailable'] }), 'meeting-notice')).toBe(MIC_UNAVAILABLE_NOTICE);
    const both = notes({ notices: ['pc-unavailable', 'mic-unavailable'] });
    expect(both.match(/data-testid="meeting-notice"/g)).toHaveLength(2);
    expect(both.indexOf(PC_UNAVAILABLE_NOTICE)).toBeGreaterThan(-1);
    expect(both.indexOf(PC_UNAVAILABLE_NOTICE)).toBeLessThan(both.indexOf(MIC_UNAVAILABLE_NOTICE));
    expect(has(notes({}), 'meeting-notice')).toBe(false);
  });
});

describe('the menu', () => {
  const panel = renderToStaticMarkup(React.createElement(BarMenu, menuProps()));
  it('offers only what the bar may do: the automatic-answer switch, the two ranges, Open Howdunnit and End meeting', () => {
    expect(has(panel, 'bar-menu-panel')).toBe(true);
    expect(panel.match(/role="switch"/g)).toHaveLength(1);
    expect(tag(panel, 'menu-auto-answer')).toContain('aria-checked="true"');
    expect(panel.match(/type="range"/g)).toHaveLength(2);
    expect(panel.match(/<button/g)).toHaveLength(2 + 1); // Open Howdunnit, End meeting and the switch
    expect(has(panel, 'open-main')).toBe(true);
    expect(has(panel, 'menu-end')).toBe(true);
  });
  it('limits the ranges to the values the settings accept', () => {
    expect(panel).toMatch(new RegExp(`type="range"[^>]*min="${OPACITY_MIN}"|min="${OPACITY_MIN}"[^>]*type="range"`));
    expect(panel).toContain(`max="${OPACITY_MAX}"`);
    expect(panel).toContain(`min="${FONT_MIN}"`);
    expect(panel).toContain(`max="${FONT_MAX}"`);
  });
  it('shows why a change was not saved, as an alert, and nothing when it was', () => {
    const html = renderToStaticMarkup(
      React.createElement(BarMenu, menuProps({ saveError: 'Setting not saved: Not available from this window.' })),
    );
    expect(tag(html, 'bar-save-error')).toContain('role="alert"');
    expect(textOf(html, 'bar-save-error')).toContain('Not available from this window.');
    expect(has(panel, 'bar-save-error')).toBe(false);
  });
  it('the automatic-answer switch is always usable: off, it can be switched on in the middle of the meeting', () => {
    const html = renderToStaticMarkup(React.createElement(BarMenu, menuProps({ autoOn: false })));
    expect(tag(html, 'menu-auto-answer')).toContain('aria-checked="false"');
    expect(html).not.toContain('aria-disabled="true"');
    expect(isDisabled(html, 'menu-auto-answer')).toBe(false);
  });
  it('shows a stored opacity below the range as the range minimum', () => {
    const html = renderToStaticMarkup(React.createElement(BarMenu, menuProps({ opacity: 0.3 })));
    expect(html).toContain(`${Math.round(OPACITY_MIN * 100)}%`);
    expect(html).not.toContain('30%');
  });
});

describe('the answer card', () => {
  const working: AskState = { ...initialAsk, status: 'working', projectId: 'p1' };
  const done: AskState = {
    ...initialAsk,
    status: 'done',
    projectId: 'p1',
    text: 'It reads the retry-after header.',
  };
  const card = (state: AskState, question: string | undefined): string =>
    renderToStaticMarkup(React.createElement(AnswerCard, { state, question, onClose: noop }));

  it('is closed when there is no answer', () => {
    expect(card(initialAsk, undefined)).toBe('');
  });
  it('shows no status line, no time, the question and the answer, with a close button and a copy button that are named', () => {
    const html = card(done, 'How does the retry know when to back off?');
    expect(has(html, 'answer-card')).toBe(true);
    expect(has(html, 'ask-status')).toBe(false);
    expect(html).not.toMatch(/\d+(\.\d+)?s\b/);
    expect(html).not.toContain('$');
    expect(html).toContain('How does the retry know when to back off?');
    expect(html).toContain('It reads the retry-after header.');
    expect(tag(html, 'answer-close')).toContain('aria-label="Close answer"');
    expect(tag(html, 'copy-answer')).toContain('aria-label="Copy answer"');
  });
  it('while it is being written shows the working status and no copy button', () => {
    const html = card(working, 'Who owns the queue?');
    expect(html).toContain(STATUS_WORKING);
    expect(has(html, 'copy-answer')).toBe(false);
  });
  it('a not-found answer still shows its status', () => {
    expect(has(card({ ...done, text: '', notFound: 'the kettle' }, 'q'), 'ask-status')).toBe(true);
  });
  it('without a question yet (a heard one not announced) shows no question line and does not break', () => {
    const html = card(working, undefined);
    expect(html).not.toContain('hd-answer__q');
  });
});

describe('which question the card shows', () => {
  it('the typed one wins; a heard one is found by request id; none is none', () => {
    expect(cardQuestion('Typed?', { 5: 'Heard?' }, 5)).toBe('Typed?');
    expect(cardQuestion(null, { 5: 'Heard?' }, 5)).toBe('Heard?');
    expect(cardQuestion(null, { 5: 'Heard?' }, 6)).toBeUndefined();
    expect(cardQuestion(null, {}, null)).toBeUndefined();
  });
  it('is the same whichever of the question and the first answer event reaches the page first', () => {
    // The page keeps the question by request id and reads it when it renders, so the order of arrival is not an input.
    const known: Record<number, string> = {};
    const before = cardQuestion(null, known, 9);
    known[9] = 'Heard?';
    const after = cardQuestion(null, known, 9);
    expect([before, after]).toEqual([undefined, 'Heard?']);
    const early: Record<number, string> = { 9: 'Heard?' };
    expect(cardQuestion(null, early, 9)).toBe(after);
  });
});

describe('the collapse button', () => {
  const html = barHtml();
  it('is named, carries the shortcut in its title, and opts out of the drag region', () => {
    const t = tag(html, 'bar-collapse');
    expect(t).toContain('aria-label="Collapse the bar"');
    expect(t).toContain('title="Collapse the bar (Ctrl+Shift+\\)"');
    expect(t).toContain('bar-nodrag');
  });
  it('has no empty parentheses in its title when the shortcut is not known', () => {
    const t = tag(barHtml({}, { collapseKey: '' }), 'bar-collapse');
    expect(t).toContain('title="Collapse the bar"');
    expect(t).not.toContain('()');
  });
  it('End is still on the bar', () => {
    expect(has(html, 'meeting-stop')).toBe(true);
  });
});

describe('the listening dot on the bar', () => {
  it('is drawn while audio is captured, hidden from screen readers (the state word says it)', () => {
    const html = barHtml();
    expect(tag(html, 'bar-live')).toContain('aria-hidden="true"');
    expect(textOf(html, 'meeting-status')).toBe('Listening');
  });
  it('is not drawn while nothing is captured, and the bar does not say Listening', () => {
    const html = barHtml({ meeting: { ...listening, pcOn: false, micOn: false } });
    expect(has(html, 'bar-live')).toBe(false);
    expect(textOf(html, 'meeting-status')).not.toBe('Listening');
    expect(textOf(html, 'meeting-status')).toBe(
      textOf(barHtml({ meeting: { ...listening, pcOn: false, micUnavailable: true, micOn: false } }), 'meeting-status'),
    );
  });
  it('is drawn while only one source is on', () => {
    expect(has(barHtml({ meeting: { ...listening, micOn: false } }), 'bar-live')).toBe(true);
    expect(has(barHtml({ meeting: { ...listening, pcOn: false } }), 'bar-live')).toBe(true);
  });
  it('is not drawn while connecting', () => {
    expect(has(barHtml({ meeting: { state: 'starting' } }), 'bar-live')).toBe(false);
  });
});

describe('the tile', () => {
  const tile = (level: number, over: { onExpand?: () => void; capturing?: boolean } = {}): string =>
    renderToStaticMarkup(React.createElement(Tile, { level, capturing: true, onExpand: noop, ...over }));
  it('shows the listening dot while audio is captured and says so in its name; neither when nothing is captured', () => {
    const live = tile(0);
    expect(has(live, 'bar-live')).toBe(true);
    expect(live).toMatch(/<button[^>]*aria-label="Show the meeting bar\. Listening\."/);
    const quiet = tile(0, { capturing: false });
    expect(has(quiet, 'bar-live')).toBe(false);
    expect(quiet).toMatch(/<button[^>]*aria-label="Show the meeting bar"/);
  });
  it('is one button named Show the meeting bar, with the meter in it', () => {
    const html = tile(2, { capturing: false });
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toMatch(/<button[^>]*aria-label="Show the meeting bar"/);
    expect(has(html, 'bar-tile')).toBe(true);
    expect(has(html, 'bar-level')).toBe(true);
    expect(lit(html)).toBe(2);
  });
  it('shows no End, no Answer and no text of the meeting: the meeting cannot be ended from the tile', () => {
    const html = tile(3);
    expect(html).not.toMatch(/meeting-stop|ask-heard|ask-open|turn"|End\b/);
  });
  it('is not a drag region (it is a button: a press is a press)', () => {
    expect(tile(0)).toContain('bar-nodrag');
  });
});

describe('the microphone button while Windows has not decided', () => {
  const button = (html: string): string => /<button[^>]*data-testid="mic-control"[^>]*>/.exec(html)![0];
  const off: MeetingStatus = { ...listening, micOn: false };

  it('says it is waiting, and cannot be pressed', () => {
    const b = button(barHtml({ meeting: off, busy: { pc: false, mic: true } }));
    expect(b).toContain('aria-label="Waiting for the microphone"');
    expect(b).toContain('aria-busy="true"');
    expect(b).toContain('disabled');
    // The PC audio's button is not touched by it.
    expect(barHtml({ meeting: off, busy: { pc: false, mic: true } })).toContain('aria-label="Switch PC audio off"');
  });

  it('is as before with nothing pending, and while a live microphone is being switched off', () => {
    expect(button(barHtml({ meeting: off, busy: { pc: false, mic: false } }))).toContain('Switch microphone on');
    const stopping = button(barHtml({ busy: { pc: false, mic: true } }));
    expect(stopping).toContain('Switch microphone off');
    expect(stopping).not.toContain('aria-busy');
  });
});
