import { describe, expect, it } from 'vitest';
import { firstStep, PANEL_CLOSED, finishesSetup, previousStep } from '../../../../src/renderer/app/setup/setup-steps';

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

describe('what the first page says about where the code goes', () => {
  it('names the provider the person chooses, or the Howdunnit account where that is the only one', async () => {
    const { welcomeLead } = await import('../../../../src/renderer/app/setup/setup-steps');
    expect(welcomeLead('win32', false)).toContain('the AI provider you choose');
    expect(welcomeLead('win32', true)).toContain('your Howdunnit account');
    expect(welcomeLead('win32', true)).not.toContain('AI provider');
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
