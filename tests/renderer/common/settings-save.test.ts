import { describe, expect, it, vi } from 'vitest';
import { createSettingsSaver } from '../../../src/renderer/common/settings-save';

function later<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const refusal = (why: string): Error => new Error(`Error invoking remote method 'settings:set': Error: ${why}`);

function make() {
  const sends: Array<ReturnType<typeof later<unknown>>> = [];
  const parts = {
    apply: vi.fn(),
    send: vi.fn(() => {
      const d = later<unknown>();
      sends.push(d);
      return d.promise;
    }),
    readBack: vi.fn(() => Promise.resolve()),
    setError: vi.fn(),
  };
  return { saver: createSettingsSaver(parts), sends, ...parts };
}

describe('createSettingsSaver', () => {
  it('shows the change at once and clears the line when a write starts', () => {
    const t = make();
    void t.saver.save({ a: 1 });
    expect(t.apply).toHaveBeenCalledWith({ a: 1 });
    expect(t.setError).toHaveBeenLastCalledWith(null);
  });
  it('an accepted write says nothing and reads nothing back', async () => {
    const t = make();
    const done = t.saver.save({ a: 1 });
    t.sends[0]!.resolve(undefined);
    await done;
    expect(t.setError).toHaveBeenCalledTimes(1);
    expect(t.readBack).not.toHaveBeenCalled();
  });
  it('an older refusal after a newer accepted write shows nothing and reads nothing back', async () => {
    const t = make();
    const a = t.saver.save({ a: 1 });
    const b = t.saver.save({ a: 2 });
    t.sends[1]!.resolve(undefined);
    await b;
    t.sends[0]!.reject(refusal('no'));
    await a;
    expect(t.setError).not.toHaveBeenCalledWith(expect.stringContaining('not saved'));
    expect(t.readBack).not.toHaveBeenCalled();
  });
  it('an older refusal and then a newer refusal show the newer sentence once', async () => {
    const t = make();
    const a = t.saver.save({ a: 1 });
    const b = t.saver.save({ a: 2 });
    t.sends[0]!.reject(refusal('first'));
    await a;
    t.sends[1]!.reject(refusal('second'));
    await b;
    const sentences = t.setError.mock.calls.map((c) => c[0]).filter((m) => m !== null);
    expect(sentences).toEqual(['Setting not saved: second']);
    expect(t.readBack).toHaveBeenCalledTimes(1);
  });
  it('the latest refusal shows its sentence and reads back what main holds', async () => {
    const t = make();
    const a = t.saver.save({ a: 1 });
    t.sends[0]!.reject(refusal('no'));
    await a;
    expect(t.setError).toHaveBeenLastCalledWith('Setting not saved: no');
    expect(t.readBack).toHaveBeenCalledTimes(1);
  });
  it('a read-back that fails keeps the sentence', async () => {
    const t = make();
    t.readBack.mockRejectedValue(new Error('gone'));
    const a = t.saver.save({ a: 1 });
    t.sends[0]!.reject(refusal('no'));
    await expect(a).resolves.toBeUndefined();
    expect(t.setError).toHaveBeenLastCalledWith('Setting not saved: no');
  });
  it('hush: a refusal of a write made before it shows no sentence but still reads back', async () => {
    const t = make();
    const a = t.saver.save({ a: 1 });
    t.saver.hush();
    t.sends[0]!.reject(refusal('no'));
    await a;
    expect(t.setError.mock.calls.map((c) => c[0]).filter((m) => m !== null)).toEqual([]);
    expect(t.readBack).toHaveBeenCalledTimes(1);
  });
});
