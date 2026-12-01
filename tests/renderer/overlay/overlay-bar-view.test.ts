import { describe, expect, it } from 'vitest';
import type { HeardTurn, Settings } from '../../../src/shared/types';
import {
  alphas,
  barView,
  BAR_CARD_GAP,
  cardMaxHeight,
  heightToReport,
  shouldExpandBar,
  menuMinHeight,
  reportStep,
  measureStep,
  mayReportHeight,
  collapseReducer,
  initialCollapse,
  type CollapseState,
  type CollapseAction,
  viewportIsBar,
  TILE_VIEWPORT,
  panelReducer,
  questionFor,
  rememberQuestion,
  meetingProjectId,
  type BarInput,
} from '../../../src/renderer/overlay/bar-view';
import { useOverlayStore } from '../../../src/renderer/overlay/store';
import { autoLine, capturing, sawOwnMeeting, stateWord } from '../../../src/renderer/overlay/status';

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
const base = (over: Partial<BarInput> = {}): BarInput => ({
  meeting: { state: 'listening', meetingId: 1, projectId: 'p1', microphone: true, autoAnswer: true },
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

/** Nothing the page itself failed to open. */
const NONE = { pc: false, mic: false };

describe('whether audio is being captured: the listening dot', () => {
  const on = {
    state: 'listening',
    meetingId: 1,
    microphone: true,
    autoAnswer: false,
    pcOn: true,
    pcUnavailable: false,
    micOn: true,
    micUnavailable: false,
  } as const;
  it('is true while the meeting listens and at least one source is on', () => {
    expect(capturing(on, NONE)).toBe(true);
    expect(capturing({ ...on, pcOn: false }, NONE)).toBe(true);
    expect(capturing({ ...on, micOn: false }, NONE)).toBe(true);
    expect(capturing({ ...on }, NONE)).toBe(true);
  });
  it('is false when every source is off or unavailable', () => {
    expect(capturing({ ...on, pcOn: false, micOn: false }, NONE)).toBe(false);
    expect(capturing({ ...on, pcOn: false, micUnavailable: true }, NONE)).toBe(false);
    expect(capturing({ ...on, pcUnavailable: true, micUnavailable: true }, NONE)).toBe(false);
    expect(capturing({ ...on, micOn: false }, { pc: true, mic: false })).toBe(false);
    expect(capturing({ ...on, pcOn: false }, { pc: false, mic: true })).toBe(false);
  });
  it('is false before the meeting listens and after it stopped', () => {
    expect(capturing({ state: 'starting' }, NONE)).toBe(false);
    expect(capturing({ state: 'idle' }, NONE)).toBe(false);
    expect(capturing({ state: 'error', message: 'x' }, NONE)).toBe(false);
  });
  it('says Paused, not Listening, while the meeting runs with nothing captured', () => {
    expect(stateWord({ ...on, pcOn: false, micOn: false }, true, NONE)).toBe('Paused');
    expect(stateWord(on, true, NONE)).toBe('Listening');
    const v = barView(base({ meeting: { ...on, pcOn: false, micOn: false } }));
    expect(v.capturing).toBe(false);
    expect(v.stateWord).toBe('Paused');
    expect(barView(base({ meeting: on })).capturing).toBe(true);
  });
});

describe('the state in words', () => {
  it('says Connecting… until main says listening, then Listening', () => {
    expect(stateWord({ state: 'idle' }, true, NONE)).toBe('Connecting…');
    expect(stateWord({ state: 'starting' }, true, NONE)).toBe('Connecting…');
    expect(stateWord({ state: 'listening' }, true, NONE)).toBe('Listening');
    expect(stateWord({ state: 'error', message: 'x' }, true, NONE)).toBe('Listening stopped');
  });

  it('says Connecting… for an error or idle state seen before this bar has seen its own meeting', () => {
    expect(stateWord({ state: 'error', message: 'x' }, false, NONE)).toBe('Connecting…');
    expect(stateWord({ state: 'idle' }, false, NONE)).toBe('Connecting…');
    expect(barView(base({ meeting: { state: 'error', message: 'x' }, ownMeetingSeen: false })).stateWord).toBe(
      'Connecting…',
    );
    expect(barView(base({ meeting: { state: 'error', message: 'x' }, ownMeetingSeen: true })).stateWord).toBe(
      'Listening stopped',
    );
  });

  it('a bar has seen its own meeting once a state is starting or listening, and stays so', () => {
    expect(sawOwnMeeting(false, { state: 'error', message: 'x' })).toBe(false);
    expect(sawOwnMeeting(false, { state: 'idle' })).toBe(false);
    expect(sawOwnMeeting(false, { state: 'starting' })).toBe(true);
    expect(sawOwnMeeting(false, { state: 'listening' })).toBe(true);
    expect(sawOwnMeeting(true, { state: 'error', message: 'x' })).toBe(true);
  });
});

describe('the auto answer line', () => {
  it('has its three forms, from the setting (a live switch)', () => {
    // Each form is the one of its state: the view model's own switch decides which form a view shows.
    const view = (settingOn: boolean, paused: boolean) =>
      barView(base({ settings: settings({ autoAnswer: settingOn }), autoPaused: paused }));
    const on = view(true, false);
    const off = view(false, false);
    const paused = view(true, true);
    expect([on.autoOn, off.autoOn, paused.autoOn]).toEqual([true, false, true]);
    expect(on.autoLine).toBe(autoLine(true, false));
    expect(off.autoLine).toBe(autoLine(false, false));
    expect(paused.autoLine).toBe(autoLine(true, true));
    expect(new Set([on.autoLine, off.autoLine, paused.autoLine]).size).toBe(3);
  });
  it('a pause says nothing while the setting is off', () => {
    expect(autoLine(false, true)).toBe(autoLine(false, false));
  });
});

describe('alpha values', () => {
  it('the card is ten points above the bar, capped at one, and a low stored value shows as 0.55', () => {
    expect(alphas(0.55)).toEqual({ bar: 0.55, card: 0.65 });
    expect(alphas(0.78)).toEqual({ bar: 0.78, card: 0.88 });
    expect(alphas(0.95)).toEqual({ bar: 0.95, card: 1 });
    expect(alphas(1)).toEqual({ bar: 1, card: 1 });
    expect(alphas(0.2)).toEqual({ bar: 0.55, card: 0.65 });
    expect(alphas(Number.NaN)).toEqual({ bar: 1, card: 1 });
  });
});

describe('the page store and the meeting before', () => {
  it('a first status of error or idle does not count as the own meeting of this bar; a starting state makes it so, for good', () => {
    const st = useOverlayStore;
    st.setState({ ownMeetingSeen: false, meeting: { state: 'idle' } });
    st.getState().setMeeting({ state: 'error', message: 'x' });
    expect(st.getState().ownMeetingSeen).toBe(false);
    st.getState().setMeeting({ state: 'starting', meetingId: 2 });
    expect(st.getState().ownMeetingSeen).toBe(true);
    st.getState().setMeeting({ state: 'error', message: 'x' });
    expect(st.getState().ownMeetingSeen).toBe(true);
  });
});

describe('barView', () => {
  it('while connecting Answer and Ask are both off: nothing is heard to answer, and a field would take focus early', () => {
    const v = barView(base({ meeting: { state: 'starting', meetingId: 1, microphone: true, autoAnswer: true } }));
    expect(v.stateWord).toBe('Connecting…');
    expect(v.answerEnabled).toBe(false);
    expect(v.askEnabled).toBe(false);
    expect(v.level).toBe(0);
  });
  it('while listening Answer and Ask are on, unless there is no project or an answer is being written', () => {
    expect(barView(base()).answerEnabled).toBe(true);
    expect(
      barView(base({ meeting: { state: 'listening', meetingId: 1, microphone: true, autoAnswer: true } }))
        .answerEnabled,
    ).toBe(false);
    expect(
      barView(base({ meeting: { state: 'listening', meetingId: 1, microphone: true, autoAnswer: true } })).askEnabled,
    ).toBe(false);
    expect(barView(base({ answering: true })).answerEnabled).toBe(false);
  });
  it("the bar asks and reveals with the meeting's project, whatever the active project is", () => {
    const elsewhere = { ...settings(), activeProjectId: 'other' } as Settings;
    expect(meetingProjectId(base().meeting)).toBe('p1');
    expect(barView(base({ settings: elsewhere })).answerEnabled).toBe(true);
    expect(barView(base({ settings: { ...settings(), activeProjectId: null } as Settings })).askEnabled).toBe(true);
    // No meeting running: no project to ask about, even with an active one and a stale id in the status.
    for (const state of ['idle', 'error'] as const) expect(meetingProjectId({ state, projectId: 'p1' })).toBeNull();
  });
  it('the two audio controls are locked until the meeting is listening', () => {
    expect(barView(base({ meeting: { state: 'idle' } })).pc.disabled).toBe(true);
    expect(barView(base({ meeting: { state: 'starting', meetingId: 1 } })).mic.disabled).toBe(true);
    expect(barView(base()).pc.disabled).toBe(false);
  });
  it('the meter shows the level only while listening', () => {
    expect(barView(base({ level: 2 })).level).toBe(2);
    expect(barView(base({ level: 2, meeting: { state: 'starting' } })).level).toBe(0);
  });
  it('the latest turn is the last one, with its speaker, and the expanded list is all of them', () => {
    const turns = [turn(0, 'others', 'first'), turn(1, 'you', 'second'), turn(2, 'others', 'third', false)];
    const one = barView(base({ turns }));
    expect(one.shown.map((t) => t.text)).toEqual(['third']);
    expect(one.expandLabel).not.toBe('');
    const all = barView(base({ turns, expanded: true }));
    expect(all.shown.map((t) => t.text)).toEqual(['first', 'second', 'third']);
    expect(all.expandLabel).not.toBe(one.expandLabel); // the control says what it will do next
    expect(barView(base()).shown).toEqual([]);
  });
  it('carries the alpha values from the setting', () => {
    expect(barView(base({ settings: settings({}, 0.95) })).alpha).toEqual({ bar: 0.95, card: 1 });
    expect(barView(base({ settings: null })).alpha).toEqual({ bar: 0.78, card: 0.88 });
  });
  it('the menu switch is the setting, whatever the meeting started with, and off until the settings are read', () => {
    expect(barView(base()).autoOn).toBe(true);
    expect(barView(base({ settings: settings({ autoAnswer: false }) })).autoOn).toBe(false);
    expect(barView(base({ meeting: { state: 'listening', autoAnswer: false } })).autoOn).toBe(true);
    expect(barView(base({ settings: null })).autoOn).toBe(false);
    expect(barView(base({ settings: null })).autoLine).toBe(autoLine(false, false));
  });
});

describe('the height to report', () => {
  it('rounds up, skips the same value, and keeps inside what main accepts', () => {
    expect(heightToReport(95.2, null)).toBe(96);
    expect(heightToReport(96, 96)).toBeNull();
    expect(heightToReport(95.5, 96)).toBeNull();
    expect(heightToReport(120, 96)).toBe(120);
    expect(heightToReport(0, null)).toBeNull();
    expect(heightToReport(Number.NaN, null)).toBeNull();
    expect(heightToReport(9000, null)).toBe(4000);
    expect(heightToReport(9000, 4000)).toBeNull();
  });
  it('the card may use what is left under the bar of the height main allows the window, and never less than a readable strip', () => {
    expect(cardMaxHeight(700, 120, 8)).toBe(572);
    expect(cardMaxHeight(300, 280, 8)).toBe(120);
    expect(cardMaxHeight(0, 100, 8)).toBeUndefined();
  });
  it('the card also leaves room for the gap between the bar and the card, so its bottom edge is not cut', () => {
    expect(cardMaxHeight(700, 120, BAR_CARD_GAP)).toBe(700 - 120 - BAR_CARD_GAP);
    expect(cardMaxHeight(700, 120, 0)).toBe(580);
    expect(cardMaxHeight(700.9, 120.4, 8)).toBe(572);
  });
  it('an open menu asks the window for the room under the bar: bar, gap and panel, unless the content is already that tall', () => {
    expect(menuMinHeight({ above: 96, gap: 8, panel: 220, content: 96 })).toBe(324);
    expect(menuMinHeight({ above: 96, gap: 8, panel: 220, content: 200 })).toBe(324);
    expect(menuMinHeight({ above: 96, gap: 8, panel: 220, content: 324 })).toBeNull();
    expect(menuMinHeight({ above: 96, gap: 8, panel: 220, content: 500 })).toBeNull();
    expect(menuMinHeight({ above: 96.2, gap: 8, panel: 219.4, content: 96 })).toBe(324);
    expect(menuMinHeight({ above: 96, gap: 8, panel: 0, content: 96 })).toBeNull();
    expect(menuMinHeight({ above: 96, gap: 8, panel: Number.NaN, content: 96 })).toBeNull();
  });
  it('the resize observer step sends a height once, rounded up, and keeps what was last sent', () => {
    expect(reportStep(95.2, null)).toEqual({ send: 96, last: 96 });
    expect(reportStep(95.2, 96)).toEqual({ send: null, last: 96 });
    expect(reportStep(96, 96)).toEqual({ send: null, last: 96 });
    expect(reportStep(96.4, 96)).toEqual({ send: 97, last: 97 });
    expect(reportStep(Number.NaN, 96)).toEqual({ send: null, last: 96 });
    expect(reportStep(0, null)).toEqual({ send: null, last: null });
    let last: number | null = null;
    const sent: number[] = [];
    for (const m of [95.2, 95.9, 96, 96, 120.1, 120.1, 80]) {
      const r = reportStep(m, last);
      if (r.send !== null) sent.push(r.send);
      last = r.last;
    }
    expect(sent).toEqual([96, 121, 80]);
  });
});

describe('the heard question of an answer', () => {
  it('is found by request id whichever came first, and only the last few are kept', () => {
    let q = rememberQuestion({}, 7, 'How does retry back off?');
    expect(questionFor(q, 7)).toBe('How does retry back off?');
    expect(questionFor(q, 8)).toBeUndefined();
    expect(questionFor(q, null)).toBeUndefined();
    for (let i = 100; i < 120; i++) q = rememberQuestion(q, i, `q${i}`);
    expect(Object.keys(q).length).toBeLessThanOrEqual(8);
    expect(questionFor(q, 119)).toBe('q119');
    expect(questionFor(q, 7)).toBeUndefined();
  });
});

describe('when the collapsed bar comes back by itself', () => {
  const quiet = {
    answering: false,
    answerFailed: false,
    autoPaused: false,
    notice: null as string | null,
    noticeSeq: 0,
    answerPressed: 0,
  };
  it('when an answer starts, heard, automatic or typed (it was not being written and now is)', () => {
    expect(shouldExpandBar(quiet, { ...quiet, answering: true })).toBe(true);
  });
  it('not while an answer goes on, when it ends, or when nothing changes', () => {
    expect(shouldExpandBar({ ...quiet, answering: true }, { ...quiet, answering: true })).toBe(false);
    expect(shouldExpandBar(quiet, quiet)).toBe(false);
  });
  it('a normal finished answer does not reopen a bar the user collapsed while it was being written', () => {
    expect(shouldExpandBar({ ...quiet, answering: true }, quiet)).toBe(false);
  });
  it('an answer that ends in an error does', () => {
    expect(shouldExpandBar({ ...quiet, answering: true }, { ...quiet, answerFailed: true })).toBe(true);
    expect(shouldExpandBar({ ...quiet, answerFailed: true }, { ...quiet, answerFailed: true })).toBe(false); // an error already showing is not news
    expect(shouldExpandBar({ ...quiet, answerFailed: true }, quiet)).toBe(false); // dismissed
  });
  it('automatic answers becoming paused does, once', () => {
    expect(shouldExpandBar(quiet, { ...quiet, autoPaused: true })).toBe(true);
    expect(shouldExpandBar({ ...quiet, autoPaused: true }, { ...quiet, autoPaused: true })).toBe(false);
  });
  it('when the Answer shortcut is pressed, each press', () => {
    expect(shouldExpandBar(quiet, { ...quiet, answerPressed: 1 })).toBe(true);
    expect(shouldExpandBar({ ...quiet, answerPressed: 1 }, { ...quiet, answerPressed: 2 })).toBe(true);
    expect(shouldExpandBar({ ...quiet, answerPressed: 2 }, { ...quiet, answerPressed: 2 })).toBe(false);
  });
  it('when a notice is set, even again with the same words (the counter changes), not while it stays and not when it goes away', () => {
    expect(shouldExpandBar(quiet, { ...quiet, notice: 'Microphone unavailable', noticeSeq: 1 })).toBe(true);
    expect(shouldExpandBar({ ...quiet, notice: 'a', noticeSeq: 1 }, { ...quiet, notice: 'a', noticeSeq: 2 })).toBe(
      true,
    );
    expect(shouldExpandBar({ ...quiet, notice: 'a', noticeSeq: 1 }, { ...quiet, notice: 'b', noticeSeq: 2 })).toBe(
      true,
    );
    expect(shouldExpandBar({ ...quiet, notice: 'a', noticeSeq: 1 }, { ...quiet, notice: 'a', noticeSeq: 1 })).toBe(
      false,
    );
    expect(shouldExpandBar({ ...quiet, notice: 'a', noticeSeq: 1 }, { ...quiet, notice: null, noticeSeq: 2 })).toBe(
      false,
    );
  });
  it('an empty notice is no notice', () => {
    expect(shouldExpandBar(quiet, { ...quiet, notice: '', noticeSeq: 1 })).toBe(false);
  });
});

describe('what the page tells main about its height while the tile comes and goes', () => {
  it('sends nothing while collapsed, and nothing before main has confirmed the window is the bar size again', () => {
    expect(mayReportHeight({ collapsed: false, settled: false, confirmed: false })).toBe(true); // the bar, as it was made
    expect(mayReportHeight({ collapsed: true, settled: null, confirmed: false })).toBe(false);
    expect(mayReportHeight({ collapsed: true, settled: true, confirmed: false })).toBe(false);
    expect(mayReportHeight({ collapsed: false, settled: null, confirmed: false })).toBe(false); // asked to expand, the reply is not here yet
    expect(mayReportHeight({ collapsed: false, settled: true, confirmed: false })).toBe(false); // the window is still the tile
  });
  it('a measurement taken while the window is still tile-wide is not a measurement of the bar', () => {
    expect(viewportIsBar(TILE_VIEWPORT)).toBe(false);
    expect(viewportIsBar(TILE_VIEWPORT + 2)).toBe(false); // a scaled display reports a pixel or two more
    expect(viewportIsBar(860)).toBe(true);
    expect(viewportIsBar(Number.NaN)).toBe(false);
  });
  it('after an expand the height is sent again even when it equals the last one sent before the collapse', () => {
    expect(reportStep(120, 120)).toEqual({ send: null, last: 120 }); // before the collapse: the same height is not sent twice
    // The observer is made again after the expand with nothing sent yet (`last` starts as null), so the same height goes out once more.
    expect(reportStep(120, null)).toEqual({ send: 120, last: 120 });
  });
});

describe('the page and the window agree on which shape is drawn', () => {
  it('starts as the bar, settled', () => {
    expect(initialCollapse).toEqual({ collapsed: false, settled: false, confirmed: false });
  });
  it('a change of shape is unsettled until main replies; asking for the same shape changes nothing', () => {
    const c = collapseReducer(initialCollapse, { type: 'set', collapsed: true });
    expect(c).toEqual({ collapsed: true, settled: null, confirmed: false });
    expect(collapseReducer(c, { type: 'set', collapsed: true })).toBe(c);
    expect(collapseReducer(c, { type: 'toggle' }).collapsed).toBe(false);
  });
  it('a reply for the shape that is drawn settles it', () => {
    const c = collapseReducer(initialCollapse, { type: 'set', collapsed: true });
    expect(collapseReducer(c, { type: 'replied', call: true, ok: true })).toEqual({
      collapsed: true,
      settled: true,
      confirmed: true,
    });
    const e = collapseReducer({ collapsed: true, settled: true, confirmed: true }, { type: 'set', collapsed: false });
    expect(collapseReducer(e, { type: 'replied', call: false, ok: true })).toEqual({
      collapsed: false,
      settled: false,
      confirmed: false,
    });
  });
  it('a reply for a shape the page has already left does not settle the shape drawn', () => {
    const s = { collapsed: false, settled: null, confirmed: false };
    // A refusal changes nothing; a confirmation records what the window now is, and the drawn shape stays unsettled.
    expect(collapseReducer(s, { type: 'replied', call: true, ok: false })).toBe(s);
    expect(collapseReducer(s, { type: 'replied', call: true, ok: true })).toEqual({
      collapsed: false,
      settled: null,
      confirmed: true,
    });
  });
  it('a refused collapse puts the page back to the bar the window still is; a refused expand back to the tile', () => {
    expect(
      collapseReducer({ collapsed: true, settled: null, confirmed: false }, { type: 'replied', call: true, ok: false }),
    ).toEqual({ collapsed: false, settled: false, confirmed: false });
    expect(
      collapseReducer(
        { collapsed: false, settled: null, confirmed: true },
        { type: 'replied', call: false, ok: false },
      ),
    ).toEqual({ collapsed: true, settled: true, confirmed: true });
  });
});

describe('two changes of shape landing before the page renders', () => {
  const act = (s: CollapseState, ...as: CollapseAction[]): CollapseState => as.reduce(collapseReducer, s);
  const toggle: CollapseAction = { type: 'toggle' };
  it('two toggles with no render between leave the bar back while main still holds it', () => {
    const s = act(initialCollapse, toggle, toggle);
    expect(s.collapsed).toBe(false);
    expect(s.settled).toBe(false);
    expect(mayReportHeight(s)).toBe(true);
  });
  it('toggle, reply, toggle, toggle: back on the tile main confirmed, settled', () => {
    const s = act(initialCollapse, toggle, { type: 'replied', call: true, ok: true }, toggle, toggle);
    expect(s).toEqual({ collapsed: true, settled: true, confirmed: true });
  });
  it('toggle, toggle, toggle: one call for the tile is owed and the shape is unsettled until its reply', () => {
    const s = act(initialCollapse, toggle, toggle, toggle);
    expect(s).toEqual({ collapsed: true, settled: null, confirmed: false });
    expect(mayReportHeight(s)).toBe(false);
    expect(collapseReducer(s, { type: 'replied', call: true, ok: true })).toEqual({
      collapsed: true,
      settled: true,
      confirmed: true,
    });
  });
  it('a notice (set false) right after a collapse in one batch leaves the bar settled', () => {
    const s = act(initialCollapse, toggle, { type: 'set', collapsed: false });
    expect(s).toEqual({ collapsed: false, settled: false, confirmed: false });
  });
  it('a refusal arriving after the shape already returned changes nothing', () => {
    // The collapse was sent, then the page came back to the bar before the reply.
    const s = act(initialCollapse, toggle, toggle);
    expect(collapseReducer(s, { type: 'replied', call: true, ok: false })).toBe(s);
  });
  it('a call for another shape that main already confirmed keeps the drawn shape unsettled until its own reply', () => {
    // Sent: tile. The page toggles back before the reply; the reply for the tile arrives, then the one for the bar.
    const s = act(initialCollapse, toggle, toggle, { type: 'replied', call: true, ok: true });
    expect(s.settled).toBe(null);
    expect(collapseReducer(s, { type: 'replied', call: false, ok: true })).toEqual({
      collapsed: false,
      settled: false,
      confirmed: false,
    });
  });
});

describe('the tile width the page and main both know', () => {
  it('is the same number', async () => {
    const { TILE_WIDTH } = await import('../../../src/main/windows/window-rules');
    expect(TILE_VIEWPORT).toBe(TILE_WIDTH);
  });
});

describe("a measurement of the tile is never sent as the bar's height", () => {
  // Seen in a real run: on a quick collapse the page draws the tile while the window is still bar-wide, so the observer measures the tile (44)
  // at the bar's width and asked main for 44 before the collapse call; main remembered it and the next expand placed the bar at its minimum.
  it("sends nothing while paused, even at the bar's width, and keeps what was last sent", () => {
    expect(measureStep({ paused: true, width: 860, measured: 44 }, 114)).toEqual({ send: null, last: 114 });
    expect(measureStep({ paused: true, width: 860, measured: 113.6 }, null)).toEqual({ send: null, last: null });
  });
  it('sends nothing from a tile-wide window, and otherwise works as reportStep', () => {
    expect(measureStep({ paused: false, width: 132, measured: 44 }, null)).toEqual({ send: null, last: null });
    expect(measureStep({ paused: false, width: 860, measured: 113.6 }, null)).toEqual({ send: 114, last: 114 });
    expect(measureStep({ paused: false, width: 860, measured: 113.6 }, 114)).toEqual({ send: null, last: 114 });
  });
});

describe('panelReducer: one panel under the bar at a time', () => {
  it('toggles: the same one closes, another replaces it', () => {
    expect(panelReducer(null, { type: 'toggle', panel: 'meeting' })).toBe('meeting');
    expect(panelReducer('meeting', { type: 'toggle', panel: 'meeting' })).toBeNull();
    expect(panelReducer('mic', { type: 'toggle', panel: 'meeting' })).toBe('meeting');
    expect(panelReducer('pc', { type: 'toggle', panel: 'mic' })).toBe('mic');
    expect(panelReducer('mic', { type: 'toggle', panel: 'mic' })).toBeNull();
  });
  it('closes the one named, or any', () => {
    expect(panelReducer('mic', { type: 'close', only: 'meeting' })).toBe('mic');
    expect(panelReducer('meeting', { type: 'close', only: 'meeting' })).toBeNull();
    expect(panelReducer('pc', { type: 'close' })).toBeNull();
  });
  it('takes away a device menu whose control is locked, and nothing else', () => {
    expect(panelReducer('mic', { type: 'lock', mic: true, pc: false })).toBeNull();
    expect(panelReducer('pc', { type: 'lock', mic: true, pc: false })).toBe('pc');
    expect(panelReducer('meeting', { type: 'lock', mic: true, pc: true })).toBe('meeting');
  });
  it('the tile takes any panel away; the bar keeps it', () => {
    expect(panelReducer('meeting', { type: 'shape', collapsed: true })).toBeNull();
    expect(panelReducer('mic', { type: 'shape', collapsed: false })).toBe('mic');
  });
});
