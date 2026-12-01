import { describe, expect, it, vi } from 'vitest';
import { microphoneMenu } from '../../../src/renderer/common/devices';
import { watchMicrophones, type MicrophoneSource } from '../../../src/renderer/app/audio-test/microphones';

const dev = (deviceId: string, label: string, kind = 'audioinput') => ({ deviceId, kind, label });
const WINDOWS = [
  dev('default', 'Default - Desk mic'),
  dev('communications', 'Communications - Desk mic'),
  dev('a1', 'Desk mic'),
  dev('b2', 'Headset'),
  dev('o1', 'Speakers', 'audiooutput'),
  dev('c3', ''),
];

describe('the microphone menu', () => {
  it('lists every named microphone once, without the Windows default copies and without outputs or unnamed devices', () => {
    expect(microphoneMenu(WINDOWS)).toEqual([
      { id: 'a1', label: 'Desk mic' },
      { id: 'b2', label: 'Headset' },
    ]);
  });
  it('is empty when Windows lists no microphone', () => {
    expect(microphoneMenu([dev('o1', 'Speakers', 'audiooutput')])).toEqual([]);
  });
});

function fakeMedia(first: unknown[]) {
  let listener: (() => void) | null = null;
  let devices = first;
  const media = {
    enumerateDevices: vi.fn(async () => devices),
    addEventListener: vi.fn((_: string, fn: () => void) => void (listener = fn)),
    removeEventListener: vi.fn((_: string, fn: () => void) => void (listener === fn && (listener = null))),
  } as unknown as MicrophoneSource;
  return {
    media,
    plug: (next: unknown[]) => void ((devices = next), listener?.()),
    hasListener: () => listener !== null,
  };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('watching the microphones', () => {
  it('lists them at once, and again each time Windows says a device came or went', async () => {
    const f = fakeMedia(WINDOWS);
    const seen: unknown[] = [];
    const stop = watchMicrophones(f.media, (list) => seen.push(list));
    await flush();
    expect(seen).toEqual([
      [
        { id: 'a1', label: 'Desk mic' },
        { id: 'b2', label: 'Headset' },
      ],
    ]);
    f.plug([...WINDOWS, dev('d4', 'USB mic')]);
    await flush();
    expect(seen.at(-1)).toEqual([
      { id: 'a1', label: 'Desk mic' },
      { id: 'b2', label: 'Headset' },
      { id: 'd4', label: 'USB mic' },
    ]);
    f.plug([dev('b2', 'Headset')]);
    await flush();
    expect(seen.at(-1)).toEqual([{ id: 'b2', label: 'Headset' }]);
    stop();
    expect(f.hasListener()).toBe(false);
  });

  it('says nothing after it was stopped, and keeps the last list when a read fails', async () => {
    const f = fakeMedia(WINDOWS);
    const seen: unknown[] = [];
    const stop = watchMicrophones(f.media, (list) => seen.push(list));
    stop();
    await flush();
    expect(seen).toEqual([]);
    const g = fakeMedia(WINDOWS);
    const got: unknown[] = [];
    watchMicrophones(g.media, (list) => got.push(list));
    await flush();
    (g.media.enumerateDevices as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('x'));
    g.plug(WINDOWS);
    await flush();
    expect(got).toHaveLength(1);
  });

  it('an older read that finishes after a newer one does not replace it', async () => {
    let release: (v: unknown[]) => void = () => undefined;
    const slow = new Promise<unknown[]>((r) => (release = r));
    let calls = 0;
    let listener: () => void = () => undefined;
    const media = {
      enumerateDevices: vi.fn(() => (++calls === 1 ? slow : Promise.resolve([dev('b2', 'Headset')]))),
      addEventListener: (_: string, fn: () => void) => void (listener = fn),
      removeEventListener: () => undefined,
    } as unknown as MicrophoneSource;
    const seen: unknown[] = [];
    watchMicrophones(media, (l) => seen.push(l));
    listener();
    await flush();
    release([dev('a1', 'Desk mic')]);
    await flush();
    expect(seen).toEqual([[{ id: 'b2', label: 'Headset' }]]);
  });
});
