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
  it('is true only in the Store build with answers on the account', () => {
    expect(listensThroughAccount('howdunnit')).toBe(true);
    expect(listensThroughAccount('anthropic')).toBe(false);
    h.store = false;
    expect(listensThroughAccount('howdunnit')).toBe(false); // the GitHub build never listens through the account
  });
});
