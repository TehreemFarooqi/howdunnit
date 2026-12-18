import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PlanStepView, type PlanStepViewProps } from '../../../../src/renderer/app/plans/PlanStep';
import type { PlanList } from '../../../../src/shared/payments';

// No DOM in this suite: a screen is drawn to markup and read back by role and accessible name.
const html = (el: React.ReactElement): string => renderToStaticMarkup(el);
const strip = (s: string): string =>
  s
    .split(/<[^>]*>/)
    .join('')
    .replace(/&amp;|&#x27;|&quot;/g, (m) => ({ '&amp;': '&', '&#x27;': "'", '&quot;': '"' })[m]!);
interface Found {
  attrs: string;
  text: string;
}
const all = (markup: string, tag: string): Found[] =>
  [...markup.matchAll(new RegExp(`<${tag}\\b([^>]*)>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => ({
    attrs: m[1] ?? '',
    text: strip(m[2] ?? '').trim(),
  }));
const buttons = (markup: string): Found[] => all(markup, 'button');
const buttonNamed = (markup: string, name: string): Found | undefined => buttons(markup).find((b) => b.text === name);
const attr = (f: Found | undefined, name: string): string | undefined =>
  new RegExp(`\\s${name}="([^"]*)"`).exec(f?.attrs ?? '')?.[1];

const list: PlanList = {
  currency: 'USD',
  plans: [
    {
      id: 'starter',
      name: 'Starter',
      limits: { meetingMinutes: 240, typedQuestions: 500, newPages: 30, pageUpdates: 60, projects: 2 },
      prices: { month: 2400, year: 22800 },
    },
    {
      id: 'pro',
      name: 'Pro',
      limits: { meetingMinutes: 600, typedQuestions: 1500, newPages: 90, pageUpdates: 180, projects: 5 },
      prices: { month: 5900, year: 58800 },
    },
    {
      id: 'power',
      name: 'Power',
      limits: { meetingMinutes: 1200, typedQuestions: 4000, newPages: 200, pageUpdates: 400, projects: 12 },
      prices: { month: 11900, year: null },
    },
  ],
};

const noop = (): void => undefined;
const view = (over: Partial<PlanStepViewProps> = {}): PlanStepViewProps => ({
  load: { kind: 'ready', list },
  period: 'month',
  phase: 'choose',
  busyPlan: null,
  error: null,
  onPeriod: noop,
  onChoose: noop,
  onRetry: noop,
  onCancel: noop,
  ...over,
});

describe('choosing a plan', () => {
  it('is a dialog named Choose a plan, with a Choose button per plan, named for it', () => {
    const m = html(React.createElement(PlanStepView, view()));
    expect(m).toContain('role="dialog"');
    expect(all(m, 'h2').map((h) => h.text)).toEqual(['Choose a plan']);
    expect(buttons(m).map((b) => b.text)).toEqual([
      'Monthly',
      'Yearly',
      'Choose Starter',
      'Choose Pro',
      'Choose Power',
      'Cancel',
    ]);
  });

  it('the period switch is two toggle buttons in a named group; the chosen one is pressed', () => {
    const month = html(React.createElement(PlanStepView, view()));
    expect(month).toMatch(/role="group"[^>]*aria-label="Billing period"/);
    expect(attr(buttonNamed(month, 'Monthly'), 'aria-pressed')).toBe('true');
    expect(attr(buttonNamed(month, 'Yearly'), 'aria-pressed')).toBe('false');
    const year = html(React.createElement(PlanStepView, view({ period: 'year' })));
    expect(attr(buttonNamed(year, 'Monthly'), 'aria-pressed')).toBe('false');
    expect(attr(buttonNamed(year, 'Yearly'), 'aria-pressed')).toBe('true');
  });

  it('each card names its plan, its price for the period and its limits, with prices from the server', () => {
    const m = html(React.createElement(PlanStepView, view()));
    const text = strip(m);
    for (const line of [
      '$24 a month',
      '$59 a month',
      '$119 a month',
      '4 hours of meetings a month',
      '500 typed questions a month',
      '2 projects',
      '12 projects',
    ])
      expect(text).toContain(line);
    const y = strip(html(React.createElement(PlanStepView, view({ period: 'year' }))));
    expect(y).toContain('$19 a month, billed $228 a year');
    expect(y).toContain('$49 a month, billed $588 a year');
  });

  it('a plan not offered for the period cannot be chosen, and says so', () => {
    const y = html(React.createElement(PlanStepView, view({ period: 'year' })));
    const power = buttonNamed(y, 'Choose Power');
    expect(power?.attrs).toMatch(/\sdisabled(=|\s|$)/);
    expect(strip(y)).toContain('Not offered yearly');
    expect(buttonNamed(y, 'Choose Pro')?.attrs).not.toMatch(/\sdisabled(=|\s|$)/);
  });

  it('a plan being started keeps focus: its button is aria-disabled, not disabled, and the others are the same', () => {
    const m = html(React.createElement(PlanStepView, view({ busyPlan: 'pro' })));
    for (const name of ['Choose Starter', 'Choose Pro', 'Choose Power']) {
      const b = buttonNamed(m, name);
      expect(attr(b, 'aria-disabled')).toBe('true');
      expect(b?.attrs).not.toMatch(/\sdisabled(=|\s|$)/);
    }
  });

  it('shows what went wrong as an alert', () => {
    const m = html(React.createElement(PlanStepView, view({ error: 'Payments are not available right now.' })));
    expect(m).toMatch(/role="alert"[^>]*>[\s\S]*Payments are not available right now\./);
  });

  it('while the plans load it says so and offers only Cancel; when they fail it offers Try again', () => {
    const loading = html(React.createElement(PlanStepView, view({ load: { kind: 'loading' } })));
    expect(buttons(loading).map((b) => b.text)).toEqual(['Cancel']);
    expect(strip(loading)).toContain('Loading the plans.');
    const failed = html(React.createElement(PlanStepView, view({ load: { kind: 'failed', message: 'No network.' } })));
    expect(buttons(failed).map((b) => b.text)).toEqual(['Try again', 'Cancel']);
    expect(failed).toContain('role="alert"');
    expect(strip(failed)).toContain('No network.');
  });
});

describe('an account that already has a subscription', () => {
  it('is offered Manage billing and no plan to choose', () => {
    const m = html(React.createElement(PlanStepView, view({ subscribed: true })));
    expect(buttons(m).map((b) => b.text)).toEqual(['Manage billing', 'Cancel']);
    expect(strip(m)).toContain('already has a subscription');
  });
});

describe('waiting for the payment', () => {
  it('says to finish paying in the browser, announces it, and offers Cancel only', () => {
    const m = html(React.createElement(PlanStepView, view({ phase: 'waiting' })));
    expect(m).toMatch(
      /role="status"[^>]*>[\s\S]*Finish paying in your browser\. Howdunnit carries on when the payment arrives\./,
    );
    expect(buttons(m).map((b) => b.text)).toEqual(['Cancel']);
    expect(all(m, 'h2').map((h) => h.text)).toEqual(['Waiting for your payment']);
  });

  it('after the wait runs out it says no payment was seen and offers Cancel only', () => {
    const m = html(React.createElement(PlanStepView, view({ phase: 'gave-up' })));
    expect(strip(m)).toContain('has not seen a payment');
    expect(buttons(m).map((b) => b.text)).toEqual(['Cancel']);
  });
});
