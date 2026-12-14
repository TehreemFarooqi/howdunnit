import { describe, expect, it } from 'vitest';
import { CLOUD_PROVIDER_IDS, PROVIDER_IDS, isAccountProviderId, specOf } from '../../src/shared/providers';
import { SECRET_IDS } from '../../src/shared/secret-ids';

describe('the Howdunnit account provider', () => {
  it('is a provider of its own kind with the fixed host and Claude models', () => {
    const spec = specOf('howdunnit');
    expect(spec).toMatchObject({ kind: 'account', host: 'https://api.howdunnit.com', apiPath: '/v1' });
    expect(spec && 'models' in spec ? spec.models : null).toEqual({
      answer: 'claude-sonnet-5-5',
      question: 'claude-haiku-5-5',
      notes: 'claude-sonnet-5-5',
      extract: 'claude-haiku-5-5',
    });
    expect(PROVIDER_IDS).toContain('howdunnit');
    expect(isAccountProviderId('howdunnit')).toBe(true);
    expect(isAccountProviderId('anthropic')).toBe(false);
  });

  it('is not a keyed cloud provider, so a page can never write its secret', () => {
    expect(CLOUD_PROVIDER_IDS).not.toContain('howdunnit');
    expect(SECRET_IDS).not.toContain('howdunnit');
  });
});
