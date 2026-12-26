import { WHY_SECTION_MAX } from './page-limits';
import { clean, controlToSpace } from '../model/text';

// The sizes and headings of a functionality page: a lead and four sections, with "Why it is this way" from the decision records
// after them. An answer cuts a page at the limit computed here (retrieve/select.ts).

/**
 * The characters of the lead and of each section, and the fewest a part has. These are the length targets the brief states: a
 * functionality page is about 8,400 characters (a lead of about 400 and four sections of about 2,000), because several pages are sent
 * together with every answer. A target is not a limit: the hand-in accepts a part up to its ceiling (`ceilingOf`), so a writer that
 * writes near its target is never refused. Measurements count against the targets.
 */
export const PAGE_CHARS = { lead: 400, section: 2_000, required: 8 } as const;
/** A hand-in part may be this many times its target before the tool refuses it. */
export const CEILING_FACTOR = 1.5;
/** The hard ceiling of a part whose target is `target` characters. */
export const ceilingOf = (target: number): number => Math.round(target * CEILING_FACTOR);

/** The section headings of a built page, in the order the page has them. The lead comes first and has none. */
export const PAGE_HEADINGS = {
  does: '## What it does and what starts it',
  how: '## How it goes',
  setsUp: '## What it sets up, reads and checks',
  dependsOn: '## What it depends on and what depends on it',
} as const;

type SectionName = keyof typeof PAGE_HEADINGS;
const SECTION_ORDER: readonly SectionName[] = ['does', 'how', 'setsUp', 'dependsOn'];

/** One line of text: no control characters, no line breaks. */
export const plainLine = (s: string): string => clean(controlToSpace(s).replace(/\[[^\s[\]]*:[0-9][0-9\-–]*\]/g, ''));

/**
 * The most characters a text built by `buildSections` can have: the lead and every section at its limit, the headings, and the joins
 * between them. Computed from the limits, never written by hand, so a change of a limit moves it.
 */
export function maxSectionedChars(lead: number, sections: ReadonlyArray<{ heading: string; max: number }>): number {
  return lead + sections.reduce((n, s) => n + s.max + s.heading.length + 1 + 2, 0);
}

/**
 * The most characters a page built from a full hand-in can have: the lead and every section at its ceiling, the headings, the joins and the
 * longest "Why it is this way" section the app can add. It is computed from the limits above, never written by hand, so a change of a
 * limit moves it.
 */
export function maxPageChars(): number {
  return (
    maxSectionedChars(
      ceilingOf(PAGE_CHARS.lead),
      SECTION_ORDER.map((s) => ({ heading: PAGE_HEADINGS[s], max: ceilingOf(PAGE_CHARS.section) })),
    ) +
    2 +
    WHY_SECTION_MAX
  );
}

export const roundUp500 = (n: number): number => Math.ceil(n / 500) * 500;
/** The page limit: the largest page a full hand-in builds, rounded up to the next 500. A page is never cut when it is sent below this. */
export const PAGE_LIMIT = roundUp500(maxPageChars());
