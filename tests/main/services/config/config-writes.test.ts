import { describe, expect, it } from 'vitest';
import { configWriteInFlight, trackConfigWrite } from '../../../../src/main/services/config/config-writes';

const deferred = () => {
  let resolve: () => void = () => undefined;
  let reject: (e: unknown) => void = () => undefined;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe('a settings or key write in progress', () => {
  it('is seen from the call until it settles, and two at once until both settle', async () => {
    expect(configWriteInFlight()).toBe(false);
    const a = deferred();
    const b = deferred();
    const ta = trackConfigWrite(a.promise);
    const tb = trackConfigWrite(b.promise);
    expect(configWriteInFlight()).toBe(true);
    a.resolve();
    await ta;
    expect(configWriteInFlight()).toBe(true);
    b.resolve();
    await tb;
    expect(configWriteInFlight()).toBe(false);
  });

  it('a write that fails is no longer in progress, and its failure reaches the caller', async () => {
    const a = deferred();
    const t = trackConfigWrite(a.promise);
    a.reject(new Error('disk full'));
    await expect(t).rejects.toThrow('disk full');
    expect(configWriteInFlight()).toBe(false);
  });
});
