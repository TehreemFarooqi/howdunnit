import { describe, expect, it } from 'vitest';
import { sanitizeStoredSettings, settingsPatchSchema } from '../../src/shared/settings-schema';

describe('settings:set and the account provider', () => {
  it('refuses to switch the answers provider to the account provider', () => {
    expect(settingsPatchSchema.safeParse({ llm: { provider: 'howdunnit' } }).success).toBe(false);
  });
  it('still accepts switching to a keyed provider', () => {
    expect(settingsPatchSchema.safeParse({ llm: { provider: 'anthropic' } }).success).toBe(true);
  });
  it('keeps the account provider in stored settings, so a restart does not lose the choice', () => {
    const s = sanitizeStoredSettings({ llm: { provider: 'howdunnit', model: 'claude-sonnet-5-5', maxTokens: 2000 } });
    expect(s.llm?.provider).toBe('howdunnit');
    expect(s.llm?.model).toBe('claude-sonnet-5-5');
  });
});
