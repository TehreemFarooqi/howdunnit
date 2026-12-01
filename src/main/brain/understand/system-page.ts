import { z } from 'zod';
import {
  PAGE_CHARS,
  buildSections,
  ceilingOf,
  maxSectionedChars,
  requiredText,
  roundUp500,
  sourcesFieldFor,
  type BuiltPage,
  type RefIndex,
} from './page-text';

// The system page (the page of the notes with the id `system`, sent with every question): what the system is for, how it flows from start to end, its
// parts, what talks to what, and how it is run and deployed, as prose. It replaces the overview. It is handed in once, joined by the
// app under its own headings, with the same source resolution, code-block counting and redaction last as every other page of the notes
// (see page-text.ts). Nothing is sent back to its writer.

/** The length targets of the lead and of each section. A hand-in is refused above a section's ceiling (`ceilingOf`); the largest page a full hand-in builds is what the notes keep of the system page (SYSTEM_PAGE_MAX_CHARS in retrieve/select.ts). */
export const SYSTEM_CHARS = {
  lead: PAGE_CHARS.lead,
  purpose: 1_200,
  flow: 2_500,
  parts: 2_500,
  boundaries: 1_200,
  running: 1_000,
} as const;

/** The section headings of the system page, in order. The lead comes first and has no heading. */
export const SYSTEM_HEADINGS = {
  purpose: '## What it is for',
  flow: '## How it flows',
  parts: '## The parts',
  boundaries: '## What talks to what',
  running: '## How it is run and deployed',
} as const;

type SectionName = keyof typeof SYSTEM_HEADINGS;
const SECTION_ORDER: readonly SectionName[] = ['purpose', 'flow', 'parts', 'boundaries', 'running'];

/** What submit_system takes: every section is required. */
export const systemInput = z.object({
  lead: requiredText(
    'Two or three sentences saying what this system is and does, for someone who knows a little about software.',
    SYSTEM_CHARS.lead,
  ),
  purpose: requiredText(
    'What the system is for, in the words of the business it serves: who uses it and what they get from it.',
    SYSTEM_CHARS.purpose,
  ),
  flow: requiredText(
    'How the system flows from start to end, naming the main functionalities (those with no parent) in the order things happen.',
    SYSTEM_CHARS.flow,
  ),
  parts: requiredText(
    'The parts of the system by their real names (folders, main files, outside systems) and what each does.',
    SYSTEM_CHARS.parts,
  ),
  boundaries: requiredText('What talks to what and what runs where.', SYSTEM_CHARS.boundaries),
  running: requiredText(
    'How the system is built, run and deployed, and where its settings come from.',
    SYSTEM_CHARS.running,
  ),
  sources: sourcesFieldFor(['lead', 'purpose', 'flow', 'parts', 'boundaries', 'running']),
});

export type SystemInput = z.infer<typeof systemInput>;

/** The system page the hand-in stands for. */
export function buildSystemPage(input: SystemInput, index: RefIndex): BuiltPage {
  return buildSections(
    input.lead,
    SECTION_ORDER.map((name) => ({ name, heading: SYSTEM_HEADINGS[name], text: input[name] })),
    input.sources,
    index,
  );
}

/** The most characters a system page built from a full hand-in can have, computed from the ceilings. */
export function maxSystemChars(): number {
  return maxSectionedChars(
    ceilingOf(SYSTEM_CHARS.lead),
    SECTION_ORDER.map((s) => ({ heading: SYSTEM_HEADINGS[s], max: ceilingOf(SYSTEM_CHARS[s]) })),
  );
}

/** The length the system page is aimed at: the same sum over the targets. Measurements count against it. */
export function targetSystemChars(): number {
  return maxSectionedChars(
    SYSTEM_CHARS.lead,
    SECTION_ORDER.map((s) => ({ heading: SYSTEM_HEADINGS[s], max: SYSTEM_CHARS[s] })),
  );
}

/** The system page limit: the largest page a full hand-in builds, rounded up to the next 500. */
export const SYSTEM_BOUND = roundUp500(maxSystemChars());
