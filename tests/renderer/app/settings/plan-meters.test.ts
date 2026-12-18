import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PlanMeters } from '../../../../src/renderer/app/settings/PlanMeters';
import { metersOf, minutesText } from '../../../../src/renderer/app/settings/plan-meters';
import type { AccountStatus } from '../../../../src/shared/types';

type Readable = Extract<AccountStatus, { email: string }>;
const readable = (over: Partial<Readable> = {}): Readable => ({
  signedIn: true,
  email: 'a@b.test',
  status: 'active',
  plan: { id: 'starter', name: 'Starter' },
  limits: { meetingMinutes: 240, typedQuestions: 500, newPages: 30, pageUpdates: 60, projects: 2 },
  used: { meetingMinutes: 80, typedQuestions: 3, newPages: 30, pageUpdates: 0 },
  resetsAt: '2027-01-01T00:00:00.000Z',
  projectsConnected: 1,
  ...over,
});

interface Parsed {
  name: string;
  now: string;
  min: string;
  max: string;
  text: string;
  tag: string;
}
/** Each element with role="meter": its accessible name (from aria-labelledby), values and value text. */
function metersIn(markup: string): Parsed[] {
  const out: Parsed[] = [];
  for (const m of markup.matchAll(/<(\w+)([^>]*role="meter"[^>]*)>/g)) {
    const attrs = m[2]!;
    const get = (n: string) => new RegExp(`${n}="([^"]*)"`).exec(attrs)?.[1] ?? '';
    const label = get('aria-labelledby');
    const named = new RegExp(`id="${label}"[^>]*>([^<]*)<`).exec(markup)?.[1] ?? '';
    out.push({
      name: named,
      now: get('aria-valuenow'),
      min: get('aria-valuemin'),
      max: get('aria-valuemax'),
      text: get('aria-valuetext'),
      tag: m[0],
    });
  }
  return out;
}
const draw = (s: Readable) => renderToStaticMarkup(createElement(PlanMeters, { status: s }));

describe('minutesText', () => {
  it.each([
    [0, '0 min'],
    [45, '45 min'],
    [60, '1 h'],
    [80, '1 h 20 min'],
    [240, '4 h'],
  ])('%i minutes reads %s', (n, text) => expect(minutesText(n)).toBe(text));
});

describe('the plan meters', () => {
  it('draws one meter per limit, each with a name, bounds and a value text', () => {
    const m = metersIn(draw(readable()));
    expect(m.map((x) => x.name)).toEqual(['Meeting time', 'Typed questions', 'New pages', 'Page updates', 'Projects']);
    for (const x of m) expect(x.min).toBe('0');
    expect(m.map((x) => [x.now, x.max])).toEqual([
      ['80', '240'],
      ['3', '500'],
      ['30', '30'],
      ['0', '60'],
      ['1', '2'],
    ]);
    expect(m[0]!.text).toBe('1 h 20 min of 4 h');
    expect(m[1]!.text).toBe('3 of 500');
    expect(m[4]!.text).toBe('1 of 2');
  });

  it('a full meter is only full: no alert role, no error class', () => {
    const markup = draw(readable());
    expect(markup).not.toMatch(/role="alert"/);
    expect(markup).not.toMatch(/error|danger|marker/i);
  });

  it('a limit of zero is an empty meter with finite values', () => {
    const z = readable({ limits: { meetingMinutes: 0, typedQuestions: 0, newPages: 0, pageUpdates: 0, projects: 0 } });
    const m = metersIn(draw(z));
    for (const x of m) expect(x.max).toBe('0');
    expect(metersOf(z).every((x) => x.fill === 0)).toBe(true);
    expect(draw(z)).not.toMatch(/NaN|Infinity/);
  });

  it('use above the limit stays inside the meter bounds, with the real figures in the value text', () => {
    const over = readable({ used: { meetingMinutes: 999, typedQuestions: 0, newPages: 0, pageUpdates: 0 } });
    expect(metersOf(over)[0]!.fill).toBe(100);
    const first = metersIn(draw(over))[0]!;
    expect(first.now).toBe(first.max);
    expect(first.text).toContain(minutesText(999));
  });

  it('says when the counts start again, with a machine-readable date', () => {
    const markup = draw(readable());
    expect(markup).toMatch(/<time dateTime="2027-01-01T00:00:00.000Z">1 January<\/time>/);
  });

  it('shows the plan name', () => {
    expect(draw(readable())).toContain('Starter');
  });
});
