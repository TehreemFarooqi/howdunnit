import { describe, expect, it } from 'vitest';
import { ACCOUNT_SENTENCES, ACCOUNT_UNREACHABLE_SENTENCE, LISTEN_SENTENCES } from '../../src/shared/account-reasons';
import { servicesNamedIn } from '../helpers/account-wording';

describe('the sentences shown for the account', () => {
  it('name no service underneath', () => {
    const all = [...Object.values(ACCOUNT_SENTENCES), ...Object.values(LISTEN_SENTENCES), ACCOUNT_UNREACHABLE_SENTENCE];
    for (const s of all) expect(servicesNamedIn(s), s).toEqual([]);
  });
});
