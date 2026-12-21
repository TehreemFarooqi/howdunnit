import { describe, expect, it } from 'vitest';
import {
  autoUseNow,
  firstStep,
  PANEL_CLOSED,
  finishesSetup,
  previousStep,
} from '../../../../src/renderer/app/setup/setup-steps';

describe('first-run wording', () => {
  it('on a Mac the lead says this Mac, and on Windows and Linux it says this PC', async () => {
    const mod = (await import('../../../../src/renderer/app/setup/setup-steps')) as Record<string, unknown>;
    const welcomeLead = mod.welcomeLead as ((platform: string) => string) | undefined;
    expect(welcomeLead).toEqual(expect.any(Function));
    expect(welcomeLead!('darwin')).toMatch(/this Mac/);
    expect(welcomeLead!('darwin')).not.toMatch(/this PC/);
    expect(welcomeLead!('win32')).toMatch(/this PC/);
    expect(welcomeLead!('linux')).toMatch(/this PC/);
  });
});

describe('welcome step logic', () => {
  it('opens on the welcome step only when the account is listed', () => {
    expect(firstStep(true)).toBe(0);
    expect(firstStep(false)).toBe(1);
  });

  it('keeps Back from step 2 on step 1', () => {
    expect(previousStep(2)).toBe(1);
  });

  it('uses the account at once only when active, not yet in use and not yet tried', () => {
    expect(autoUseNow({ status: 'active', inUse: false, tried: false })).toBe(true);
    expect(autoUseNow({ status: 'active', inUse: true, tried: false })).toBe(false);
    expect(autoUseNow({ status: 'active', inUse: false, tried: true })).toBe(false);
    expect(autoUseNow({ status: 'pending', inUse: false, tried: false })).toBe(true);
    expect(autoUseNow({ status: 'pending', inUse: true, tried: false })).toBe(false);
    for (const status of ['unavailable', 'unreadable'] as const) {
      expect(autoUseNow({ status, inUse: false, tried: false })).toBe(true);
    }
    for (const status of ['signed-out', 'stopped'] as const) {
      expect(autoUseNow({ status, inUse: false, tried: false })).toBe(false);
    }
  });
});

describe('closing the sign-in panel', () => {
  it('forgets the account status it read, so a later page starts from signed out', () => {
    expect(PANEL_CLOSED).toEqual({ intent: undefined, account: 'signed-out' });
  });
});

describe('when the sign-in on the welcome page finishes setup', () => {
  it('finishes for a signed-in account that is not stopped once answers use it, not before; a paused or unreachable service included', () => {
    for (const status of ['active', 'pending', 'unavailable', 'unreadable'] as const) {
      expect(finishesSetup({ status, inUse: true })).toBe(true);
      expect(finishesSetup({ status, inUse: false })).toBe(false);
    }
  });
  it('stays on the page for every other state', () => {
    for (const status of ['signed-out', 'stopped'] as const) {
      expect(finishesSetup({ status, inUse: false })).toBe(false);
      expect(finishesSetup({ status, inUse: true })).toBe(false);
    }
  });
});
