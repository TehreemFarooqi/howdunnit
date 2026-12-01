import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { microphoneListState, type DeviceInfo } from '../../../../src/renderer/common/devices';
import { panelAfterShape } from '../../../../src/renderer/overlay/bar-view';
import { DeviceMenu, MIC_LIST_SENTENCES } from '../../../../src/renderer/overlay/components/DeviceMenu';

const input = (deviceId: string, label: string): DeviceInfo => ({ deviceId, kind: 'audioinput', label });

describe('the state of the microphone list', () => {
  it('is loading until enumerateDevices has answered, whatever the list holds', () => {
    expect(microphoneListState({ loaded: false, failed: false, devices: [], holdsMicrophone: false })).toBe('loading');
    expect(microphoneListState({ loaded: false, failed: false, devices: [], holdsMicrophone: true })).toBe('loading');
  });
  it('is failed when enumerateDevices rejected', () => {
    expect(microphoneListState({ loaded: false, failed: true, devices: [], holdsMicrophone: true })).toBe('failed');
  });
  it('is no-names when Windows gave no names because the page holds no microphone', () => {
    expect(microphoneListState({ loaded: true, failed: false, devices: [], holdsMicrophone: false })).toBe('no-names');
    expect(
      microphoneListState({ loaded: true, failed: false, devices: [input('a', '')], holdsMicrophone: false }),
    ).toBe('no-names');
  });
  it('is empty only when the page holds a microphone and Windows still lists no named input', () => {
    expect(microphoneListState({ loaded: true, failed: false, devices: [], holdsMicrophone: true })).toBe('empty');
    expect(
      microphoneListState({
        loaded: true,
        failed: false,
        devices: [{ deviceId: 'x', kind: 'audiooutput', label: 'Speakers' }],
        holdsMicrophone: true,
      }),
    ).toBe('empty');
  });
  it('is choices whenever a named microphone is listed', () => {
    expect(
      microphoneListState({ loaded: true, failed: false, devices: [input('a', 'Desk mic')], holdsMicrophone: false }),
    ).toBe('choices');
    expect(
      microphoneListState({ loaded: true, failed: false, devices: [input('a', 'Desk mic')], holdsMicrophone: true }),
    ).toBe('choices');
  });
});

const menu = (over: Partial<React.ComponentProps<typeof DeviceMenu>> = {}): string =>
  renderToStaticMarkup(
    React.createElement(DeviceMenu, {
      kind: 'mic',
      choices: [],
      listState: 'choices',
      currentId: null,
      outputName: null,
      busy: false,
      onChoose: () => undefined,
      onClose: () => undefined,
      ...over,
    }),
  );

describe('the microphone menu', () => {
  it('says nothing about the list while it loads', () => {
    const html = menu({ listState: 'loading' });
    expect(html).not.toContain('mic-choice');
    for (const sentence of Object.values(MIC_LIST_SENTENCES)) expect(html).not.toContain(sentence);
  });
  it('gives each state of the list its own sentence and no other sentence', () => {
    for (const state of ['no-names', 'failed', 'empty'] as const) {
      const html = menu({ listState: state });
      expect(html).toContain(MIC_LIST_SENTENCES[state]);
      for (const other of ['no-names', 'failed', 'empty'] as const)
        if (other !== state) expect(html).not.toContain(MIC_LIST_SENTENCES[other]);
    }
  });
  it('lists the choices with the open one ticked', () => {
    const html = menu({
      choices: [
        { id: 'a', label: 'Desk mic' },
        { id: 'b', label: 'Headset' },
      ],
      currentId: 'b',
    });
    expect(html.match(/data-testid="mic-choice"/g)).toHaveLength(2);
    expect(html).toMatch(/aria-pressed="true"[^>]*title="Headset"|title="Headset"[^>]*aria-pressed="true"/);
  });
  it('disables every choice, for assistive technology as well, while that source is busy', () => {
    const choices = [{ id: 'a', label: 'Desk mic' }];
    expect(menu({ choices, busy: false })).not.toContain('disabled');
    const html = menu({ choices, busy: true });
    expect(html).toMatch(
      /<button[^>]*data-testid="mic-choice"[^>]*disabled=""|<button[^>]*disabled=""[^>]*data-testid="mic-choice"/,
    );
  });
});

describe('a device menu and the collapse', () => {
  it('collapsing closes any open panel, and expanding does not bring it back', () => {
    for (const open of ['mic', 'pc', 'meeting'] as const) {
      const collapsed = panelAfterShape(open, true);
      expect(collapsed).toBeNull();
      expect(panelAfterShape(collapsed, false)).toBeNull();
    }
    expect(panelAfterShape('mic', false)).toBe('mic');
    expect(panelAfterShape(null, true)).toBeNull();
  });
});
