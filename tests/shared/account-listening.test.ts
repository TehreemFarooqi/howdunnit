import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ store: true }));
vi.mock('../../src/shared/flavour', () => ({
  get FLAVOUR() {
    return h.store ? 'store' : 'github';
  },
  accountAvailable: () => h.store,
}));

import { listensThroughAccount } from '../../src/shared/account-listening';

beforeEach(() => {
  h.store = true;
});

describe('listensThroughAccount', () => {
  it('is true only in the Store build', () => {
    expect(listensThroughAccount()).toBe(true);
    h.store = false;
    expect(listensThroughAccount()).toBe(false); // the GitHub build never listens through the account
  });
});
