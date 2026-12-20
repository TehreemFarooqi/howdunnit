import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PlanStepView, type PlanStepViewProps } from '../../../../src/renderer/app/plans/PlanStep';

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

const noop = (): void => undefined;
const view = (over: Partial<PlanStepViewProps> = {}): PlanStepViewProps => ({
  phase: 'choose',
  email: 'person@example.test',
  opening: false,
  error: null,
  onOpenPricing: noop,
  onCancel: noop,
  ...over,
});

describe('choosing a plan', () => {
  it('is a dialog named Choose a plan with one action that opens the pricing page, and Cancel', () => {
    const m = html(React.createElement(PlanStepView, view()));
    expect(m).toContain('role="dialog"');
    expect(all(m, 'h2').map((h) => h.text)).toEqual(['Choose a plan']);
    expect(buttons(m).map((b) => b.text)).toEqual(['Open the pricing page', 'Cancel']);
  });

  it('names the account the person buys with, and lists no plan, price or limit', () => {
    const text = strip(html(React.createElement(PlanStepView, view())));
    expect(text).toContain('person@example.test');
    expect(text).not.toMatch(/\$|a month|Starter|Pro\b|Power|hours of meetings/);
  });

  it('while the page is being opened the button keeps focus: aria-disabled, not disabled', () => {
    const b = buttonNamed(html(React.createElement(PlanStepView, view({ opening: true }))), 'Open the pricing page');
    expect(attr(b, 'aria-disabled')).toBe('true');
    expect(b?.attrs).not.toMatch(/\sdisabled(=|\s|$)/);
  });

  it('shows what went wrong as an alert', () => {
    const m = html(React.createElement(PlanStepView, view({ error: 'Something went wrong.' })));
    expect(m).toMatch(/role="alert"[^>]*>[\s\S]*Something went wrong\./);
  });
});

describe('an account that already has a subscription', () => {
  it('is offered Manage account and no pricing page', () => {
    const m = html(React.createElement(PlanStepView, view({ subscribed: true })));
    expect(buttons(m).map((b) => b.text)).toEqual(['Manage account', 'Cancel']);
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
