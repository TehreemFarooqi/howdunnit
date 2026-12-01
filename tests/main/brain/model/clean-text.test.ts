import { describe, expect, it } from 'vitest';
import { clean, controlToSpace } from '../../../../src/main/brain/model/text';
import { plainLine } from '../../../../src/main/brain/understand/page-text';
import { cleanProjectName } from '../../../../src/main/services/project/consent-text';

// Untrusted repo text reaches prompts through these cleaners. Each formula below is the one a call site used before they shared
// one function, copied as it was, so a change in what a site returns shows up here.
const CC = (s: string): string => s.replace(/\p{Cc}+/gu, ' ');
const TODAY: Record<string, (s: string, max?: number) => string> = {
  'dependencies.ts:44': (s) => CC(s).replace(/\s+/g, ' ').trim(),
  'entry-points.ts:33': (s) => CC(s).replace(/\s+/g, ' ').trim().slice(0, 120),
  'flow-code.ts:57': (s) => CC(s).replace(/\s+/g, ' ').trim().slice(0, 300),
  'flow-walk.ts:52': (s) => CC(s).replace(/\s+/g, ' ').trim().slice(0, 200),
  'map.ts:132': (s, max = 0) => CC(s).replace(/\s+/g, ' ').trim().slice(0, max),
  'prompts.ts:29': (s, max = 0) => CC(s).replace(/\s+/g, ' ').trim().slice(0, max),
  'page-why.ts:43': (s) => CC(s).replace(/\s+/g, ' ').trim(),
  'tools.ts:38': (s) => CC(s).replace(/\s+/g, ' ').trim(),
  'map-digest.ts:55': (s, max = 0) => {
    const t = s.replace(/[\p{Cc}\s]+/gu, ' ').trim();
    return t.length > max ? `${t.slice(0, max - 1)}…` : t;
  },
  'page-notes.ts:45': (s) =>
    CC(s)
      .replace(/[ \t]+/g, ' ')
      .trim(),
  'page-notes.ts:46': (s) =>
    CC(s)
      .replace(/[ \t]+/g, ' ')
      .trim()
      .replace(/\s+/g, ' '),
  'page-text.ts:137': (s) =>
    s
      .replace(/\p{Cc}+/gu, ' ')
      .replace(/\[[^\s[\]]*:[0-9][0-9\-–]*\]/g, '')
      .replace(/\s+/g, ' ')
      .trim(),
  'stage-system.ts:19': (s) => CC(s).trim(),
  'consent-text.ts:46': (s) => CC(s).replace(/\s+/g, ' ').trim().slice(0, 80) || 'this project',
};

const SAMPLES = [
  ' a\u0000\u0000b\t\tc\r\n d\u00a0\u00a0e ',
  'x\u007fy\u0085z w\ufeffv',
  '[src/a.ts:1-2] see [b\u0000c:3] ok',
  'ab👍🏽cd',
  'x'.repeat(130) + '\u0001end',
  '\ud800',
  'x'.repeat(119) + '👍',
  '',
];

describe('the cleaners of untrusted text', () => {
  it("today's formulas give these outputs", () => {
    expect(TODAY['dependencies.ts:44'](SAMPLES[0])).toBe('a b c d e');
    expect(TODAY['entry-points.ts:33']('ab👍🏽cd'.repeat(30)).length).toBe(120);
    expect(TODAY['map-digest.ts:55'](SAMPLES[0], 5)).toBe('a b …');
    expect(TODAY['page-notes.ts:45'](SAMPLES[0])).toBe('a b c d\u00a0\u00a0e');
    expect(TODAY['stage-system.ts:19'](SAMPLES[0])).toBe('a b c  d\u00a0\u00a0e');
    expect(TODAY['page-text.ts:137'](SAMPLES[2])).toBe('see [b c:3] ok');
  });

  it.each(SAMPLES)('the shared cleaner gives each site its old output: %j', (s) => {
    expect(clean(s)).toBe(TODAY['dependencies.ts:44'](s));
    for (const n of [3, 80, 120, 200, 300]) expect(clean(s, n)).toBe(TODAY['prompts.ts:29'](s, n));
    for (const n of [5, 40, 400])
      expect(((t) => (t.length > n ? `${t.slice(0, n - 1)}…` : t))(clean(s))).toBe(TODAY['map-digest.ts:55'](s, n));
    expect(clean(s)).toBe(TODAY['page-notes.ts:46'](s));
    expect(
      controlToSpace(s)
        .replace(/[ \t]+/g, ' ')
        .trim(),
    ).toBe(TODAY['page-notes.ts:45'](s));
    expect(clean(s, 120)).toBe(TODAY['entry-points.ts:33'](s));
    expect(controlToSpace(s).trim()).toBe(TODAY['stage-system.ts:19'](s));
    expect(plainLine(s)).toBe(TODAY['page-text.ts:137'](s));
    expect(cleanProjectName(s)).toBe(TODAY['consent-text.ts:46'](s));
  });
});
