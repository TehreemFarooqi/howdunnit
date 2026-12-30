import { describe, expect, it } from 'vitest';
import { firstStep, PANEL_CLOSED, finishesSetup, previousStep } from '../../../../src/renderer/app/setup/setup-steps';

describe('welcome step logic', () => {
  it('opens on the welcome step only when the account is listed', () => {
    expect(firstStep(true)).toBe(0);
    expect(firstStep(false)).toBe(1);
  });

  it('keeps Back from step 2 on step 1', () => {
    expect(previousStep(2)).toBe(1);
  });
});

describe('closing the sign-in panel', () => {
  it('forgets the account status it read, so a later page starts from signed out', () => {
    expect(PANEL_CLOSED).toEqual({ intent: undefined, account: 'signed-out' });
  });
});

describe('when the sign-in on the welcome page finishes setup', () => {
  it('finishes for a signed-in account that is not stopped; a paused or unreachable service included', () => {
    for (const status of ['active', 'pending', 'unavailable', 'unreadable'] as const) {
      expect(finishesSetup(status)).toBe(true);
    }
  });
  it('stays on the page for every other state', () => {
    for (const status of ['signed-out', 'stopped'] as const) {
      expect(finishesSetup(status)).toBe(false);
    }
  });
});
