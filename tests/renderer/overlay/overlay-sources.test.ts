import { afterEach, describe, expect, it } from 'vitest';
import { MIC_UNAVAILABLE_NOTICE, PC_UNAVAILABLE_NOTICE } from '../../../src/shared/audio';
import type { MeetingStatus, Settings } from '../../../src/shared/types';
import { barView } from '../../../src/renderer/overlay/bar-view';
import { matchMicrophone, microphoneChoices, outputName, type DeviceInfo } from '../../../src/renderer/common/devices';
import { noticeCodesShown, noticeSentence, sourceState } from '../../../src/renderer/overlay/status';

const live: MeetingStatus = {
  state: 'listening',
  meetingId: 1,
  microphone: true,
  autoAnswer: true,
  pcOn: true,
  pcUnavailable: false,
  micOn: true,
  micUnavailable: false,
};
const none = { pc: false, mic: false };
const input = (m: Partial<MeetingStatus> = {}, failed = none) => ({
  meeting: { ...live, ...m },
  ownMeetingSeen: true,
  failed,
  notices: [] as Array<'pc-unavailable' | 'mic-unavailable'>,
  turns: [],
  settings: {
    activeProjectId: 'p1',
    meeting: { microphone: true, autoAnswer: true },
    overlay: { opacity: 0.78, fontSize: 13 },
  } as Settings,
  level: 0,
  autoPaused: false,
  expanded: false,
  answering: false,
});

describe('Mac wording for system audio', () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it('names Mac audio on the bar controls', () => {
    (globalThis as { window?: unknown }).window = { howdunnit: { hostPlatform: () => 'darwin' } };
    expect(barView(input()).pc.name).toBe('Switch Mac audio off');
    expect(barView(input({ pcOn: false })).pc.name).toBe('Switch Mac audio on');
    expect(barView(input()).pc.menuLabel).toBe('Mac audio device');
    expect(noticeSentence('pc-unavailable', none)).toContain('Mac audio');
  });

  // macOS asks for a permission once: after a refusal the line has to say where it is turned back on.
  it('says where in System Settings a source this page could not open is turned on, on a Mac only', () => {
    const on = (platform: string) => {
      (globalThis as { window?: unknown }).window = { howdunnit: { hostPlatform: () => platform } };
      const failed = { pc: true, mic: true };
      return { pc: noticeSentence('pc-unavailable', failed), mic: noticeSentence('mic-unavailable', failed) };
    };
    const mac = on('darwin');
    expect(mac.mic).toContain(MIC_UNAVAILABLE_NOTICE);
    expect(mac.mic).toMatch(/System Settings.*Privacy & Security.*Microphone/);
    expect(mac.pc).toMatch(/System Settings.*Privacy & Security.*Screen & System Audio Recording/);
    for (const platform of ['win32', 'linux'])
      expect(on(platform)).toEqual({ pc: PC_UNAVAILABLE_NOTICE, mic: MIC_UNAVAILABLE_NOTICE });
  });

  // Main reports the same codes when the speech service's connection fails: the permission is fine then.
  it('does not send a Mac to System Settings for a source that opened and was lost elsewhere', () => {
    (globalThis as { window?: unknown }).window = { howdunnit: { hostPlatform: () => 'darwin' } };
    for (const code of ['pc-unavailable', 'mic-unavailable'] as const)
      expect(noticeSentence(code, { pc: false, mic: false })).not.toContain('System Settings');
    expect(noticeSentence('mic-unavailable', { pc: true, mic: false })).not.toContain('System Settings');
  });
});

describe('the state of each source', () => {
  it('is on, off or unavailable while listening, from the status and from what the page itself could not open', () => {
    expect(sourceState(live, none, 'pc')).toBe('on');
    expect(sourceState(live, none, 'mic')).toBe('on');
    expect(sourceState({ ...live, pcOn: false }, none, 'pc')).toBe('off');
    expect(sourceState({ ...live, micOn: false }, none, 'mic')).toBe('off');
    expect(sourceState({ ...live, pcUnavailable: true }, none, 'pc')).toBe('unavailable');
    expect(sourceState({ ...live, micUnavailable: true }, none, 'mic')).toBe('unavailable');
    // The page could not open it: main was told to switch it off, and the control still says it is unavailable.
    expect(sourceState({ ...live, micOn: false }, { pc: false, mic: true }, 'mic')).toBe('unavailable');
    expect(sourceState({ ...live, pcOn: false }, { pc: true, mic: false }, 'pc')).toBe('unavailable');
  });
  it('is starting until the meeting is listening', () => {
    expect(sourceState({ ...live, state: 'starting' }, none, 'pc')).toBe('starting');
    expect(sourceState({ ...live, state: 'starting' }, none, 'mic')).toBe('starting');
    expect(sourceState({ state: 'idle' }, none, 'pc')).toBe('starting');
  });
});

describe('the two controls', () => {
  const v = (m: Partial<MeetingStatus> = {}, failed = none) => barView(input(m, failed));
  it('say what pressing does, and are enabled while the meeting listens', () => {
    expect(v().pc).toMatchObject({ state: 'on', name: 'Switch PC audio off', disabled: false });
    expect(v().mic).toMatchObject({ state: 'on', name: 'Switch microphone off', disabled: false });
    expect(v({ pcOn: false }).pc).toMatchObject({ state: 'off', name: 'Switch PC audio on', disabled: false });
    expect(v({ micOn: false }).mic).toMatchObject({ state: 'off', name: 'Switch microphone on', disabled: false });
    expect(v({ pcUnavailable: true }).pc).toMatchObject({
      state: 'unavailable',
      name: 'Try PC audio again',
      disabled: false,
    });
    expect(v({ micUnavailable: true }).mic).toMatchObject({
      state: 'unavailable',
      name: 'Try the microphone again',
      disabled: false,
    });
  });
  it('a microphone that was off at the start is an enabled off control that switches it on', () => {
    expect(v({ micOn: false }).mic).toMatchObject({
      state: 'off',
      name: 'Switch microphone on',
      disabled: false,
      menuDisabled: false,
    });
  });
  it('are disabled while the meeting is starting', () => {
    const view = v({ state: 'starting' });
    expect(view.pc).toMatchObject({ disabled: true, menuDisabled: true, name: 'PC audio is not ready yet' });
    expect(view.mic).toMatchObject({ disabled: true, menuDisabled: true, name: 'The microphone is not ready yet' });
  });
  it('carry the menu button names', () => {
    expect(v().pc.menuLabel).toBe('PC audio device');
    expect(v().mic.menuLabel).toBe('Choose microphone');
    expect(v().mic.menuDisabled).toBe(false);
    expect(v({ micOn: false }).mic.menuDisabled).toBe(false);
  });
});

describe('the notice lines', () => {
  it('come from codes, the PC audio first, and never from a sentence', () => {
    expect(noticeCodesShown([], none)).toEqual([]);
    expect(noticeCodesShown(['mic-unavailable'], none)).toEqual(['mic-unavailable']);
    expect(noticeCodesShown(['pc-unavailable', 'mic-unavailable'], none)).toEqual([
      'pc-unavailable',
      'mic-unavailable',
    ]);
    expect(noticeCodesShown([], { pc: false, mic: true })).toEqual(['mic-unavailable']);
    expect(noticeCodesShown(['mic-unavailable'], { pc: true, mic: true })).toEqual([
      'pc-unavailable',
      'mic-unavailable',
    ]);
  });
  it('show the fixed sentences', () => {
    expect(noticeSentence('pc-unavailable', none)).toBe(PC_UNAVAILABLE_NOTICE);
    expect(noticeSentence('mic-unavailable', none)).toBe(MIC_UNAVAILABLE_NOTICE);
    expect(barView({ ...input(), notices: ['pc-unavailable', 'mic-unavailable'] }).notices).toEqual([
      PC_UNAVAILABLE_NOTICE,
      MIC_UNAVAILABLE_NOTICE,
    ]);
    expect(barView(input()).notices).toEqual([]);
  });
});

const d = (deviceId: string, label: string, kind = 'audioinput'): DeviceInfo => ({ deviceId, label, kind });
describe('the saved microphone', () => {
  const list = [
    d('default', 'Default - Desk mic'),
    d('a1', 'Desk mic'),
    d('b2', 'Headset'),
    d('x', 'Speakers', 'audiooutput'),
  ];
  it('is matched by id first', () => {
    expect(matchMicrophone(list, { id: 'b2', label: 'Something else' })?.deviceId).toBe('b2');
  });
  it('is matched by label when the id is not there (ids can change)', () => {
    expect(matchMicrophone(list, { id: 'old', label: 'Headset' })?.deviceId).toBe('b2');
  });
  it('is not matched when it is gone, so the default device is used', () => {
    expect(matchMicrophone(list, { id: 'old', label: 'Gone mic' })).toBeNull();
    expect(matchMicrophone(list, null)).toBeNull();
  });
  it('is never an output device, and an empty label matches nothing', () => {
    expect(matchMicrophone(list, { id: 'x', label: 'Speakers' })).toBeNull();
    expect(matchMicrophone([d('', ''), d('a', '')], { id: 'old', label: '' })).toBeNull();
  });
});

describe('the menus', () => {
  it('list the microphones with a name, once each, and no communications alias', () => {
    const list = [
      d('default', 'Default - Desk mic'),
      d('communications', 'Communications - Desk mic'),
      d('a1', 'Desk mic'),
      d('a1', 'Desk mic'),
      d('', ''),
      d('x', 'Speakers', 'audiooutput'),
    ];
    expect(microphoneChoices(list)).toEqual([
      { id: 'default', label: 'Default - Desk mic' },
      { id: 'a1', label: 'Desk mic' },
    ]);
  });
  it('name the default output device, or nothing when Windows gave no labels', () => {
    expect(
      outputName([
        d('default', 'Default - Speakers (Realtek)', 'audiooutput'),
        d('s', 'Speakers (Realtek)', 'audiooutput'),
      ]),
    ).toBe('Default - Speakers (Realtek)');
    expect(outputName([d('default', '', 'audiooutput')])).toBeNull();
    expect(outputName([d('a1', 'Desk mic')])).toBeNull();
  });
});
