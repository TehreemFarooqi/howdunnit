import { describe, expect, it } from 'vitest';
import {
  autoUseNow,
  backFromStep1,
  firstStep,
  keysModePatch,
  previousStep,
  setupIntro,
  shouldFocusNext,
  stepLabels,
} from '../../../../src/renderer/app/setup/setup-steps';
import { DEFAULT_SETTINGS } from '../../../../src/shared/constants';
import { DEFAULT_PROVIDER } from '../../../../src/shared/providers';

describe('welcome step logic', () => {
  it('opens on the welcome step only when the account is listed', () => {
    expect(firstStep(true)).toBe(0);
    expect(firstStep(false)).toBe(1);
  });

  it('offers Back from step 1 to the welcome step only when the account is listed', () => {
    expect(backFromStep1(true)).toBe(0);
    expect(backFromStep1(false)).toBeNull();
  });

  it('keeps Back from step 2 on step 1', () => {
    expect(previousStep(2)).toBe(1);
  });

  it('labels the two steps by mode', () => {
    expect(stepLabels('account')).toEqual(['Account', 'Transcription']);
    expect(stepLabels('keys')).toEqual(['Answers', 'Transcription']);
  });

  it('moves a stored account provider to the default pair when switching to own keys', () => {
    expect(keysModePatch('howdunnit')).toEqual({
      llm: { provider: DEFAULT_PROVIDER, model: DEFAULT_SETTINGS.llm.model },
    });
    expect(keysModePatch('openai')).toBeNull();
    expect(keysModePatch(DEFAULT_PROVIDER)).toBeNull();
  });

  it('uses the account at once only when active, not yet in use and not yet tried', () => {
    expect(autoUseNow({ status: 'active', inUse: false, tried: false })).toBe(true);
    expect(autoUseNow({ status: 'active', inUse: true, tried: false })).toBe(false);
    expect(autoUseNow({ status: 'active', inUse: false, tried: true })).toBe(false);
    for (const status of ['signed-out', 'pending', 'stopped', 'unavailable', 'unreadable'] as const) {
      expect(autoUseNow({ status, inUse: false, tried: false })).toBe(false);
    }
  });
});

describe('which intro setup shows', () => {
  const base = {
    step: 1 as const,
    accountListed: true,
    mode: 'account' as const,
    account: null,
    storedProvider: 'anthropic',
  };
  it('account mode is signed out until the account reads as signed in, then signed in, on step 1', () => {
    expect(setupIntro(base)).toBe('account-signed-out');
    expect(setupIntro({ ...base, account: { status: 'signed-out' } })).toBe('account-signed-out');
    for (const status of ['pending', 'active', 'stopped', 'unavailable', 'unreadable'] as const) {
      expect(setupIntro({ ...base, account: { status } })).toBe('account-signed-in');
    }
  });
  it('step 2 with the account stored is signed in; with another provider it is own keys', () => {
    expect(setupIntro({ ...base, step: 2, account: { status: 'active' }, storedProvider: 'howdunnit' })).toBe(
      'account-signed-in',
    );
    expect(setupIntro({ ...base, step: 2, account: null, storedProvider: 'howdunnit' })).toBe('account-signed-in');
    expect(setupIntro({ ...base, step: 2, account: null, storedProvider: 'anthropic' })).toBe('keys');
  });
  it('keys mode on step 1 is own keys whatever provider is stored', () => {
    for (const storedProvider of ['howdunnit', 'anthropic', 'openai']) {
      expect(setupIntro({ ...base, mode: 'keys', storedProvider })).toBe('keys');
      expect(setupIntro({ ...base, mode: 'keys', storedProvider, account: { status: 'active' } })).toBe('keys');
    }
  });
  it('without the account listed, step 1 follows the account only when it is shown or stored', () => {
    const github = { ...base, accountListed: false, mode: 'keys' as const };
    expect(setupIntro(github)).toBe('keys');
    expect(setupIntro({ ...github, account: { status: 'signed-out' } })).toBe('account-signed-out');
    expect(setupIntro({ ...github, storedProvider: 'howdunnit' })).toBe('account-signed-out');
  });
});

describe('focus on Next after the account is used at once', () => {
  it('moves only once it was asked for, on step 1, and Next is enabled', () => {
    expect(shouldFocusNext({ pending: true, step: 1, enabled: true })).toBe(true);
    expect(shouldFocusNext({ pending: true, step: 1, enabled: false })).toBe(false);
    expect(shouldFocusNext({ pending: false, step: 1, enabled: true })).toBe(false);
    expect(shouldFocusNext({ pending: true, step: 2, enabled: true })).toBe(false);
  });
});
