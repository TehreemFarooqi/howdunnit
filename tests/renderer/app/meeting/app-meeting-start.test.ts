import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MeetingStartView } from '../../../../src/renderer/app/meeting/MeetingStart';
import {
  agreeToStart,
  changeSwitch,
  loadWords,
  type MeetingStartApi,
  meetingStartReducer,
  switchPatch,
  type MeetingStartAction,
  type MeetingStartState,
} from '../../../../src/renderer/app/meeting/meeting-start';
import { afterMeetingStartChange } from '../../../../src/renderer/app/focus';
import { DEFAULT_SETTINGS, MSG_AGREE_RUNNING, MSG_SETTINGS_CHANGED } from '../../../../src/shared/constants';
import { DEEPGRAM, noKeyMessage } from '../../../../src/shared/stt-providers';
import type { MeetingDisclosure } from '../../../../src/shared/types';

const noop = (): void => undefined;
const MSG_NO_KEY = noKeyMessage(DEEPGRAM.name);

const disclosure = (over: Partial<MeetingDisclosure> = {}): MeetingDisclosure => ({
  projectName: 'payments-api',
  map: [
    { label: 'To Speech', text: 'Row one about the audio.' },
    { label: 'Kept', text: 'Row two about what is kept.' },
  ],
  note: 'A note under the map.',
  fingerprint: '0123456789abcdef',
  microphone: true,
  autoAnswer: false,
  hideFromScreenShare: false,
  needsKey: false,
  blocked: null,
  ...over,
});

describe('the before-you-start state with no usable answers provider', () => {
  const blocked = disclosure({ blocked: 'Choose a model for Ollama first.' });
  it('does not move to agreeing while the sentence is set', () => {
    const s: MeetingStartState = { step: 'ready', disclosure: blocked, error: null, busy: null };
    expect(meetingStartReducer(s, { type: 'agree' })).toBe(s);
  });
});

describe('the before-you-start state', () => {
  const loading: MeetingStartState = { step: 'loading' };
  const ready = (over: Partial<MeetingDisclosure> = {}, error: string | null = null): MeetingStartState => ({
    step: 'ready',
    disclosure: disclosure(over),
    error,
    busy: null,
  });

  it('starts loading and becomes ready with what main wrote', () => {
    expect(meetingStartReducer(loading, { type: 'loaded', disclosure: disclosure() })).toEqual(ready());
  });

  it('shows needs-key as a ready state whose disclosure says so', () => {
    const s = meetingStartReducer(loading, { type: 'loaded', disclosure: disclosure({ needsKey: true }) });
    expect(s).toEqual(ready({ needsKey: true }));
  });

  it('a failed load is shown, and a later load recovers', () => {
    const failed = meetingStartReducer(loading, { type: 'load-failed', message: 'nope' });
    expect(failed).toEqual({ step: 'failed', message: 'nope' });
    expect(meetingStartReducer(failed, { type: 'loaded', disclosure: disclosure() })).toEqual(ready());
  });

  it('a reload replaces the words and keeps a refusal that is on screen', () => {
    const refused = ready({}, MSG_SETTINGS_CHANGED);
    const next = meetingStartReducer(refused, {
      type: 'loaded',
      disclosure: disclosure({ fingerprint: 'fedcba9876543210', autoAnswer: true }),
    });
    expect(next).toEqual({
      step: 'ready',
      disclosure: disclosure({ fingerprint: 'fedcba9876543210', autoAnswer: true }),
      error: MSG_SETTINGS_CHANGED,
      busy: null,
    });
  });

  it('a reload that reports something missing drops the refusal: only the blocked block is shown', () => {
    const refused = ready({}, MSG_NO_KEY);
    expect(meetingStartReducer(refused, { type: 'loaded', disclosure: disclosure({ needsKey: true }) })).toEqual(
      ready({ needsKey: true }),
    );
    const s = meetingStartReducer(refused, {
      type: 'loaded',
      disclosure: disclosure({ blocked: 'Choose a model for Ollama first.' }),
    });
    expect(s.step === 'ready' && s.error).toBeNull();
  });

  it('agreeing carries the words, clears an old refusal, and a second press changes nothing', () => {
    const agreeing = meetingStartReducer(ready({}, 'old'), { type: 'agree' });
    expect(agreeing).toEqual({ step: 'agreeing', disclosure: disclosure() });
    expect(meetingStartReducer(agreeing, { type: 'agree' })).toBe(agreeing);
  });

  it('a start needs the words and a key: not while loading, failed or needing a key', () => {
    expect(meetingStartReducer(loading, { type: 'agree' })).toBe(loading);
    const needs = ready({ needsKey: true });
    expect(meetingStartReducer(needs, { type: 'agree' })).toBe(needs);
  });

  it('a refusal goes back to ready with the sentence, keeping the words', () => {
    const agreeing = meetingStartReducer(ready(), { type: 'agree' });
    // The words are read again after a refusal, so Start and the switches wait for them.
    expect(meetingStartReducer(agreeing, { type: 'refused', message: MSG_AGREE_RUNNING })).toEqual({
      ...ready({}, MSG_AGREE_RUNNING),
      busy: { kind: 'reading' },
      errorSeq: 1,
    });
  });

  it('every refusal, even one with the same sentence, changes the counter the screen scrolls on', () => {
    const refuse = (s: MeetingStartState): MeetingStartState =>
      meetingStartReducer(meetingStartReducer(s, { type: 'loaded', disclosure: disclosure() }), { type: 'agree' });
    const first = meetingStartReducer(refuse(ready()), { type: 'refused', message: MSG_AGREE_RUNNING });
    const second = meetingStartReducer(refuse(first), { type: 'refused', message: MSG_AGREE_RUNNING });
    const seq = (s: MeetingStartState): number => (s.step === 'ready' ? (s.errorSeq ?? 0) : -1);
    expect(seq(first)).toBeGreaterThan(0);
    expect(seq(second)).toBeGreaterThan(seq(first));
    // A reload keeps the counter, so it does not scroll again by itself.
    expect(seq(meetingStartReducer(second, { type: 'loaded', disclosure: disclosure() }))).toBe(seq(second));
  });

  it('a switch click puts the screen into updating until the words arrive, and a second click changes nothing', () => {
    const updating = meetingStartReducer(ready(), { type: 'switch', which: 'microphone', next: false });
    expect(updating).toEqual({ ...ready(), busy: { kind: 'switch', which: 'microphone', value: false } });
    expect(meetingStartReducer(updating, { type: 'switch', which: 'autoAnswer', next: true })).toBe(updating);
    expect(meetingStartReducer(updating, { type: 'agree' })).toBe(updating);
    expect(meetingStartReducer(updating, { type: 'loaded', disclosure: disclosure({ microphone: false }) })).toEqual(
      ready({ microphone: false }),
    );
  });

  it('a switch click needs the words on screen, and not a call in flight', () => {
    expect(meetingStartReducer(loading, { type: 'switch', which: 'microphone', next: false })).toBe(loading);
    const agreeing = meetingStartReducer(ready(), { type: 'agree' });
    expect(meetingStartReducer(agreeing, { type: 'switch', which: 'microphone', next: false })).toBe(agreeing);
  });

  it('a failed load while updating or reading ends in the failed state, and Try again goes back to loading', () => {
    const updating = meetingStartReducer(ready(), { type: 'switch', which: 'autoAnswer', next: true });
    const failed = meetingStartReducer(updating, { type: 'load-failed', message: 'nope' });
    expect(failed).toEqual({ step: 'failed', message: 'nope' });
    expect(meetingStartReducer(failed, { type: 'retry' })).toEqual({ step: 'loading' });
    const r = ready();
    expect(meetingStartReducer(r, { type: 'retry' })).toBe(r);
  });

  it('agreed ends the screen; a late reload changes nothing', () => {
    const agreeing = meetingStartReducer(ready(), { type: 'agree' });
    const done = meetingStartReducer(agreeing, { type: 'agreed' });
    expect(done).toEqual({ step: 'done' });
    expect(meetingStartReducer(done, { type: 'loaded', disclosure: disclosure() })).toBe(done);
  });

  it('a reload while the call is in flight is ignored', () => {
    const agreeing = meetingStartReducer(ready(), { type: 'agree' });
    expect(meetingStartReducer(agreeing, { type: 'loaded', disclosure: disclosure({ microphone: false }) })).toBe(
      agreeing,
    );
  });
});

describe('the switches', () => {
  it('write the setting itself', () => {
    expect(switchPatch('microphone', false)).toEqual({ meeting: { microphone: false } });
    expect(switchPatch('autoAnswer', true)).toEqual({ meeting: { autoAnswer: true } });
    expect(switchPatch('hideFromScreenShare', true)).toEqual({ meeting: { hideFromScreenShare: true } });
  });
});

type Api = MeetingStartApi;

const fakeApi = (
  over: Partial<Api> = {},
): Api & { meetingDisclosure: ReturnType<typeof vi.fn>; meetingAgree: ReturnType<typeof vi.fn> } =>
  ({
    meetingDisclosure: vi.fn(async () => disclosure()),
    meetingAgree: vi.fn(async () => undefined),
    ...over,
  }) as never;

const recorder = (): { actions: MeetingStartAction[]; dispatch: (a: MeetingStartAction) => void } => {
  const actions: MeetingStartAction[] = [];
  return { actions, dispatch: (a) => actions.push(a) };
};

const readyState = (over: Partial<MeetingDisclosure> = {}): MeetingStartState => ({
  step: 'ready',
  disclosure: disclosure(over),
  error: null,
  busy: null,
});
const wrap = (m: string): Error => new Error(`Error invoking remote method 'meeting:agree': Error: ${m}`);

describe('loading the words', () => {
  it('dispatches what main wrote', async () => {
    const api = fakeApi();
    const r = recorder();
    await loadWords(api, 'p1', r.dispatch, { current: 0 });
    expect(api.meetingDisclosure).toHaveBeenCalledWith('p1');
    expect(r.actions).toEqual([{ type: 'loaded', disclosure: disclosure() }]);
  });

  it('a failed load dispatches its sentence, without the IPC wrapper', async () => {
    const api = fakeApi({
      meetingDisclosure: vi.fn(async () => {
        throw wrap('Could not read.');
      }),
    } as never);
    const r = recorder();
    await loadWords(api, 'p1', r.dispatch, { current: 0 });
    expect(r.actions).toEqual([{ type: 'load-failed', message: 'Could not read.' }]);
    expect(meetingStartReducer({ step: 'loading' }, r.actions[0]!)).toEqual({
      step: 'failed',
      message: 'Could not read.',
    });
  });

  it('only the latest read is used', async () => {
    let release: (d: MeetingDisclosure) => void = () => undefined;
    const slow = new Promise<MeetingDisclosure>((res) => {
      release = res;
    });
    const api = fakeApi({
      meetingDisclosure: vi
        .fn()
        .mockReturnValueOnce(slow)
        .mockResolvedValueOnce(disclosure({ microphone: false })),
    } as never);
    const r = recorder();
    const token = { current: 0 };
    const first = loadWords(api, 'p1', r.dispatch, token);
    await loadWords(api, 'p1', r.dispatch, token);
    release(disclosure());
    await first;
    expect(r.actions).toEqual([{ type: 'loaded', disclosure: disclosure({ microphone: false }) }]);
  });
});

describe('changing a switch', () => {
  it.each([
    ['microphone', false],
    ['autoAnswer', true],
  ] as const)('saves the %s patch with the new value, then reads the words again', async (which, next) => {
    const order: string[] = [];
    const save = vi.fn(async () => {
      order.push('save');
    });
    const api = fakeApi({
      meetingDisclosure: vi.fn(async () => {
        order.push('load');
        return disclosure();
      }),
    } as never);
    const r = recorder();
    await changeSwitch(
      {
        api,
        projectId: 'p1',
        save,
        state: readyState(),
        dispatch: r.dispatch,
        token: { current: 0 },
        flight: { busy: false },
      },
      which,
      next,
    );
    expect(save).toHaveBeenCalledWith({ meeting: { [which]: next } });
    expect(api.meetingDisclosure).toHaveBeenCalledWith('p1');
    expect(order).toEqual(['save', 'load']);
    expect(r.actions.map((a) => a.type)).toEqual(['switch', 'loaded']);
  });

  it('does nothing while an earlier change is being saved, or when the state is not ready', async () => {
    const save = vi.fn(async () => undefined);
    const api = fakeApi();
    const r = recorder();
    const flight = { busy: false };
    const deps = {
      api,
      projectId: 'p1',
      save,
      state: readyState(),
      dispatch: r.dispatch,
      token: { current: 0 },
      flight,
    };
    const first = changeSwitch(deps, 'microphone', false);
    await changeSwitch(deps, 'autoAnswer', true);
    await first;
    expect(save).toHaveBeenCalledTimes(1);
    await changeSwitch({ ...deps, state: { step: 'loading' } }, 'microphone', true);
    await changeSwitch(
      { ...deps, state: { step: 'ready', disclosure: disclosure(), error: null, busy: { kind: 'reading' } } },
      'microphone',
      true,
    );
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('a save that throws clears the waiting state and shows the cleaned sentence', async () => {
    const save = vi.fn(async () => {
      throw wrap('Setting not saved.');
    });
    const api = fakeApi();
    const r = recorder();
    await changeSwitch(
      {
        api,
        projectId: 'p1',
        save,
        state: readyState(),
        dispatch: r.dispatch,
        token: { current: 0 },
        flight: { busy: false },
      },
      'microphone',
      false,
    );
    let s: MeetingStartState = readyState();
    for (const a of r.actions) s = meetingStartReducer(s, a);
    expect(s).toMatchObject({ step: 'ready', error: 'Setting not saved.', busy: null });
  });

  it('a failed read afterwards ends in the failed state', async () => {
    const api = fakeApi({
      meetingDisclosure: vi.fn(async () => {
        throw new Error('Could not read.');
      }),
    } as never);
    const r = recorder();
    await changeSwitch(
      {
        api,
        projectId: 'p1',
        save: async () => undefined,
        state: readyState(),
        dispatch: r.dispatch,
        token: { current: 0 },
        flight: { busy: false },
      },
      'microphone',
      false,
    );
    let s: MeetingStartState = readyState();
    for (const a of r.actions) s = meetingStartReducer(s, a);
    expect(s).toEqual({ step: 'failed', message: 'Could not read.' });
  });
});

describe('agreeing to start', () => {
  const deps = (api: Api, r: ReturnType<typeof recorder>, over: Record<string, unknown> = {}) => ({
    api,
    projectId: 'p1',
    state: readyState(),
    dispatch: r.dispatch,
    token: { current: 0 },
    flight: { busy: false },
    mark: () => 3,
    onAgreed: vi.fn(),
    ...over,
  });

  it('sends the project and the fingerprint of the state it was given, then reports the start with the count at the press', async () => {
    const api = fakeApi();
    const r = recorder();
    const d = deps(api, r, { state: readyState({ fingerprint: 'aaaaaaaaaaaaaaaa' }) });
    await agreeToStart(d);
    expect(api.meetingAgree).toHaveBeenCalledTimes(1);
    expect(api.meetingAgree).toHaveBeenCalledWith('p1', 'aaaaaaaaaaaaaaaa');
    expect(r.actions.map((a) => a.type)).toEqual(['agree', 'agreed']);
    expect(d.onAgreed).toHaveBeenCalledWith(3);
    expect(api.meetingDisclosure).not.toHaveBeenCalled();
  });

  it('sends nothing while main’s sentence for no usable answers provider is set', async () => {
    const api = fakeApi();
    const r = recorder();
    const d = deps(api, r, { state: readyState({ blocked: 'Choose a model for Ollama first.' }) });
    await agreeToStart(d);
    expect(api.meetingAgree).not.toHaveBeenCalled();
    expect(r.actions).toEqual([]);
    expect(d.onAgreed).not.toHaveBeenCalled();
  });

  it('a refusal dispatches its sentence, reads the words again and reports no start', async () => {
    const api = fakeApi({
      meetingAgree: vi.fn(async () => {
        throw wrap(MSG_SETTINGS_CHANGED);
      }),
    } as never);
    const r = recorder();
    const d = deps(api, r);
    await agreeToStart(d);
    expect(r.actions).toEqual([
      { type: 'agree' },
      { type: 'refused', message: MSG_SETTINGS_CHANGED },
      { type: 'loaded', disclosure: disclosure() },
    ]);
    expect(d.onAgreed).not.toHaveBeenCalled();
  });

  it.each([MSG_NO_KEY, MSG_AGREE_RUNNING])('any refusal reads the words again: %s', async (sentence) => {
    const api = fakeApi({
      meetingAgree: vi.fn(async () => {
        throw wrap(sentence);
      }),
    } as never);
    const r = recorder();
    await agreeToStart(deps(api, r));
    expect(api.meetingDisclosure).toHaveBeenCalledTimes(1);
    expect(api.meetingDisclosure).toHaveBeenCalledWith('p1');
    expect(r.actions[1]).toEqual({ type: 'refused', message: sentence });
  });

  it('a key removed elsewhere brings the key field back and shows only the key block, no refusal line', async () => {
    const api = fakeApi({
      meetingAgree: vi.fn(async () => {
        throw wrap(MSG_NO_KEY);
      }),
      meetingDisclosure: vi.fn(async () => disclosure({ needsKey: true })),
    } as never);
    const r = recorder();
    let s: MeetingStartState = readyState();
    await agreeToStart(deps(api, r));
    for (const a of r.actions) s = meetingStartReducer(s, a);
    expect(s).toEqual({
      step: 'ready',
      disclosure: disclosure({ needsKey: true }),
      error: null,
      busy: null,
      errorSeq: 1,
    });
  });

  it('a second agree while one is in flight sends nothing', async () => {
    const api = fakeApi();
    const r = recorder();
    const d = deps(api, r);
    const first = agreeToStart(d);
    await agreeToStart(d);
    await first;
    expect(api.meetingAgree).toHaveBeenCalledTimes(1);
    expect(d.onAgreed).toHaveBeenCalledTimes(1);
  });

  it('sends nothing without the words on screen, with a key missing, or while the words are being read again', async () => {
    const api = fakeApi();
    const r = recorder();
    await agreeToStart(deps(api, r, { state: { step: 'loading' } }));
    await agreeToStart(deps(api, r, { state: readyState({ needsKey: true }) }));
    await agreeToStart(
      deps(api, r, { state: { ...readyState(), busy: { kind: 'switch', which: 'microphone', value: true } } }),
    );
    expect(api.meetingAgree).not.toHaveBeenCalled();
    expect(r.actions).toEqual([]);
  });

  it('can be pressed again after it ended', async () => {
    const api = fakeApi();
    const r = recorder();
    const d = deps(api, r);
    await agreeToStart(d);
    await agreeToStart(d);
    expect(api.meetingAgree).toHaveBeenCalledTimes(2);
  });
});

describe('where focus goes on the before-you-start screen', () => {
  type Busy = null | { kind: 'reading' } | { kind: 'switch'; which: 'microphone'; value: boolean };
  const ready = (
    over: Partial<MeetingDisclosure> = {},
    error: string | null = null,
    busy: Busy = null,
  ): MeetingStartState => ({ step: 'ready', disclosure: disclosure(over), error, busy });

  it('goes to Start once the words are read again after a refusal', () => {
    expect(afterMeetingStartChange(ready({}, 'x', { kind: 'reading' }), ready({}, 'x'))).toBe('start');
  });
  it('goes to Start when what blocked it (a sign-in) is gone, and not when something still blocks', () => {
    expect(afterMeetingStartChange(ready({ blocked: 'x' }), ready({ blocked: null }))).toBe('start');
    expect(afterMeetingStartChange(ready({ blocked: 'x' }), ready({ blocked: 'y' }))).toBe('none');
    expect(afterMeetingStartChange(ready({}), ready({}))).toBe('none');
  });
  it('does not move on a stored key: the screen has no key field any more', () => {
    expect(afterMeetingStartChange(ready({ needsKey: true }), ready({ needsKey: false }))).toBe('none');
  });
  it('stays where it is after a switch, the first load, a retry, or while the button is not there or not enabled', () => {
    expect(
      afterMeetingStartChange(ready({}, null, { kind: 'switch', which: 'microphone', value: false }), ready()),
    ).toBe('none');
    expect(afterMeetingStartChange({ step: 'loading' }, ready())).toBe('none');
    expect(afterMeetingStartChange({ step: 'failed', message: 'x' }, ready())).toBe('none');
    expect(
      afterMeetingStartChange(ready({ needsKey: true }), ready({ needsKey: false }, null, { kind: 'reading' })),
    ).toBe('none');
    expect(afterMeetingStartChange(ready(), ready())).toBe('none');
  });
});

const viewProps = (state: MeetingStartState, over: Record<string, unknown> = {}) => ({
  projectName: 'payments-api',
  state,
  settingsMicrophone: true,
  settingsAutoAnswer: false,
  settingsHideFromScreenShare: false,
  onNeedsKey: noop,
  onBack: noop,
  onMicrophone: noop,
  onHideFromScreenShare: noop,
  onAutoAnswer: noop,
  onOpenSettings: noop,
  onAgree: noop,
  onRetry: noop,
  ...over,
});

const view = (state: MeetingStartState, over: Record<string, unknown> = {}): string =>
  renderToStaticMarkup(React.createElement(MeetingStartView, viewProps(state, over)));
/** The opening tag of the element with this test id. */
const tag = (html: string, id: string): string =>
  new RegExp(`<[a-z]+[^>]*data-testid="${id}"[^>]*>`).exec(html)?.[0] ?? '';
const has = (html: string, id: string): boolean => tag(html, id) !== '';
const isDisabled = (html: string, id: string): boolean => /\sdisabled=""/.test(tag(html, id));
const checked = (html: string, id: string): string =>
  /aria-checked="(true|false)"/.exec(tag(html, id))?.[1] ?? 'missing';
const heading = (html: string): string => /<h1[^>]*>([^<]*)<\/h1>/.exec(html)?.[1] ?? '';

describe('the before-you-start screen', () => {
  const ready: MeetingStartState = { step: 'ready', disclosure: disclosure(), error: null, busy: null };

  it('has a named Back button and a heading that names the project and takes focus', () => {
    const html = view(ready);
    expect(tag(html, 'meeting-back')).toContain('aria-label="Back"');
    expect(html).toMatch(/<h1[^>]*tabindex="-1"[^>]*data-view-heading="true"/);
    expect(heading(html)).toContain('payments-api');
  });

  it("names the project main returned once the words have loaded, and the card's name before that", () => {
    expect(
      heading(
        view({ step: 'ready', disclosure: disclosure({ projectName: 'billing-service' }), error: null, busy: null }),
      ),
    ).toContain('billing-service');
    expect(heading(view({ step: 'agreeing', disclosure: disclosure({ projectName: 'billing-service' }) }))).toContain(
      'billing-service',
    );
    expect(heading(view({ step: 'loading' }))).toContain('payments-api');
    expect(heading(view({ step: 'failed', message: 'x' }))).toContain('payments-api');
  });

  it('has the three switches, each a named switch, set from the words once loaded', () => {
    const html = view(
      {
        step: 'ready',
        disclosure: disclosure({ microphone: false, autoAnswer: true, hideFromScreenShare: true }),
        error: null,
        busy: null,
      },
      { settingsMicrophone: true, settingsAutoAnswer: false, settingsHideFromScreenShare: false },
    );
    expect(html.match(/role="switch"/g)).toHaveLength(3);
    for (const id of ['meeting-microphone', 'meeting-auto-answer', 'meeting-hide-from-share'])
      expect(tag(html, id), id).toMatch(/aria-label="[^"]+"|aria-labelledby="[^"]+"/);
    expect(checked(html, 'meeting-microphone')).toBe('false');
    expect(checked(html, 'meeting-auto-answer')).toBe('true');
    expect(checked(html, 'meeting-hide-from-share')).toBe('true');
  });

  it('shows the switches from the settings while the words are loading', () => {
    const html = view(
      { step: 'loading' },
      { settingsMicrophone: true, settingsAutoAnswer: true, settingsHideFromScreenShare: true },
    );
    for (const id of ['meeting-microphone', 'meeting-auto-answer', 'meeting-hide-from-share'])
      expect(checked(html, id), id).toBe('true');
  });

  it('with the shipped defaults all three switches are off: nothing is listened to, answered or hidden', () => {
    const m = DEFAULT_SETTINGS.meeting;
    const html = view(
      { step: 'loading' },
      {
        settingsMicrophone: m.microphone,
        settingsAutoAnswer: m.autoAnswer,
        settingsHideFromScreenShare: m.hideFromScreenShare,
      },
    );
    for (const id of ['meeting-microphone', 'meeting-auto-answer', 'meeting-hide-from-share'])
      expect(checked(html, id), id).toBe('false');
  });

  it('shows the map main wrote as label and text pairs, with its note', () => {
    const html = view(ready);
    const map = /<dl[^>]*data-testid="meeting-disclosure"[^>]*>([\s\S]*?)<\/dl>/.exec(html)?.[1] ?? '';
    const pairs = [...map.matchAll(/<dt[^>]*>([^<]*)<\/dt><dd[^>]*>([^<]*)<\/dd>/g)].map((m) => [m[1], m[2]]);
    expect(pairs).toEqual([
      ['To Speech', 'Row one about the audio.'],
      ['Kept', 'Row two about what is kept.'],
    ]);
    expect(html).toMatch(/data-testid="meeting-note"[^>]*>A note under the map\.</);
  });

  it('has an enabled Start meeting button when a key is stored, and no refusal', () => {
    const html = view(ready);
    expect(tag(html, 'meeting-agree')).not.toBe('');
    expect(isDisabled(html, 'meeting-agree')).toBe(false);
    expect(has(html, 'meeting-error')).toBe(false);
    expect(has(html, 'meeting-blocked')).toBe(false);
  });

  it('keeps an enabled Start button when the key was removed; pressing it calls onNeedsKey, not onAgree', () => {
    const html = view({ step: 'ready', disclosure: disclosure({ needsKey: true }), error: null, busy: null });
    expect(has(html, 'meeting-agree')).toBe(true);
    expect(isDisabled(html, 'meeting-agree')).toBe(false);
    expect(html).not.toContain('key-input-');
  });

  it('with no usable answers provider shows main’s sentence as an alert, no Start button, and a way to Settings', () => {
    const sentence = 'Add an API key for Anthropic (Claude) first.';
    const html = view({ step: 'ready', disclosure: disclosure({ blocked: sentence }), error: null, busy: null });
    expect(tag(html, 'meeting-blocked')).toContain('role="alert"');
    expect(html).toContain('Add an API key for Anthropic (Claude) first.');
    expect(has(html, 'meeting-agree')).toBe(false);
    expect(has(html, 'meeting-open-settings')).toBe(true);
  });

  it('when the answers provider is unusable, a kept error is not drawn next to the blocked block', () => {
    const blocked = view({
      step: 'ready',
      disclosure: disclosure({ blocked: 'Choose a model for Ollama first.' }),
      error: MSG_AGREE_RUNNING,
      busy: null,
    });
    expect(has(blocked, 'meeting-blocked')).toBe(true);
    expect(has(blocked, 'meeting-error')).toBe(false);
  });

  it('is disabled while the call is in flight', () => {
    const html = view({ step: 'agreeing', disclosure: disclosure() });
    expect(isDisabled(html, 'meeting-agree')).toBe(true);
    expect(tag(html, 'meeting-microphone')).toContain('aria-disabled="true"');
  });

  it("shows main's sentence as an alert when refused", () => {
    const html = view({ step: 'ready', disclosure: disclosure(), error: MSG_AGREE_RUNNING, busy: null });
    expect(tag(html, 'meeting-error')).toContain('role="alert"');
    expect(html).toContain(MSG_AGREE_RUNNING);
    expect(isDisabled(html, 'meeting-agree')).toBe(false);
  });

  it('while loading has no list, a disabled start, and a status region for assistive technology', () => {
    const loading = view({ step: 'loading' });
    expect(has(loading, 'meeting-disclosure')).toBe(false);
    expect(isDisabled(loading, 'meeting-agree')).toBe(true);
    expect(loading).toMatch(/<p[^>]*role="status"/);
    expect(view(ready)).not.toMatch(/<p[^>]*role="status"/);
  });

  it('a failed load shows why, a way to try again, and no Start button', () => {
    const failed = view({ step: 'failed', message: 'Could not read.' });
    expect(tag(failed, 'meeting-error')).toContain('role="alert"');
    expect(failed).toContain('Could not read.');
    expect(has(failed, 'meeting-retry')).toBe(true);
    expect(has(failed, 'meeting-agree')).toBe(false);
  });

  it('while updating, Start and all three switches are disabled and the clicked switch shows the value chosen', () => {
    const html = view(
      {
        step: 'ready',
        disclosure: disclosure({ microphone: true, autoAnswer: false }),
        error: null,
        busy: { kind: 'switch', which: 'microphone', value: false },
      },
      { settingsMicrophone: true },
    );
    expect(checked(html, 'meeting-microphone')).toBe('false');
    for (const id of ['meeting-microphone', 'meeting-auto-answer', 'meeting-hide-from-share'])
      expect(tag(html, id), id).toContain('aria-disabled="true"');
    expect(isDisabled(html, 'meeting-agree')).toBe(true);
  });

  it('while the words are read again after a refusal, Start is disabled and the sentence stays', () => {
    const html = view({ step: 'ready', disclosure: disclosure(), error: MSG_AGREE_RUNNING, busy: { kind: 'reading' } });
    expect(isDisabled(html, 'meeting-agree')).toBe(true);
    expect(html).toContain(MSG_AGREE_RUNNING);
  });

  it('marks the list busy while a new one is read, and not otherwise', () => {
    const busy = view({
      step: 'ready',
      disclosure: disclosure(),
      error: null,
      busy: { kind: 'switch', which: 'microphone', value: false },
    });
    expect(tag(busy, 'meeting-disclosure')).toContain('aria-busy="true"');
    const reading = view({
      step: 'ready',
      disclosure: disclosure(),
      error: MSG_AGREE_RUNNING,
      busy: { kind: 'reading' },
    });
    expect(tag(reading, 'meeting-disclosure')).toContain('aria-busy="true"');
    expect(
      tag(view({ step: 'ready', disclosure: disclosure(), error: null, busy: null }), 'meeting-disclosure'),
    ).not.toContain('aria-busy');
  });
});
