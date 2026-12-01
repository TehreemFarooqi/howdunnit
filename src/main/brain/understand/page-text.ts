import { z } from 'zod';
import { WHY_SECTION_MAX } from './page-limits';
import type { NoteLink } from '../model/note';
import { clean, controlToSpace } from '../model/text';

// A functionality page is handed in as text: a lead and four sections of connected prose, and the files and line ranges the page rests
// on. The app joins them under the section headings below, in that order, and adds "Why it is this way" from the decision records.
// Nothing is sent back to the writer and nothing is cut: what the hand-in cannot guarantee is counted in the page's record (a fenced
// code block in the prose, a source that names no indexed file). Every section of the hand-in is required plain text of at least one
// sentence, so a page always has all of its sections; a section with nothing to say holds one plain sentence saying so. Where the
// provider supports it the hand-in tool is declared strict (see services/llm/ai-sdk.ts), so the structure is guaranteed.
// Redaction is not done here. This file only trims and joins, so the redactor runs afterwards, on the final text exactly as it is
// stored (see submitPage in services/notes/build/stage-page.ts).

/**
 * The characters of the lead and of each section, and the fewest a part has. These are the length targets the brief states: a
 * functionality page is about 8,400 characters (a lead of about 400 and four sections of about 2,000), because several pages are sent
 * together with every answer. A target is not a limit: the hand-in accepts a part up to its ceiling (`ceilingOf`), so a writer that
 * writes near its target is never refused. Measurements count against the targets.
 */
export const PAGE_CHARS = { lead: 400, section: 2_000, required: 8 } as const;
/** The characters a page is aimed at: its lead and each of its sections at their targets. */
export const PAGE_TARGET_CHARS = PAGE_CHARS.lead + 4 * PAGE_CHARS.section;
/** A hand-in part may be this many times its target before the tool refuses it. */
export const CEILING_FACTOR = 1.5;
/** The hard ceiling of a part whose target is `target` characters. */
export const ceilingOf = (target: number): number => Math.round(target * CEILING_FACTOR);

/** The most sources a page names. */
export const MAX_SOURCES = 60;
/** The longest range a source may name; a longer one is cut to this many lines. */
export const MAX_REF_LINES = 120;

/** The section headings of a built page, in the order the page has them. The lead comes first and has none. */
export const PAGE_HEADINGS = {
  does: '## What it does and what starts it',
  how: '## How it goes',
  setsUp: '## What it sets up, reads and checks',
  dependsOn: '## What it depends on and what depends on it',
} as const;

type SectionName = keyof typeof PAGE_HEADINGS;
const SECTION_ORDER: readonly SectionName[] = ['does', 'how', 'setsUp', 'dependsOn'];

/** A part of a hand-in: plain text of at least a short sentence, aimed at `target` characters and refused above its ceiling. Every part is required. */
export const requiredText = (what: string, target: number) =>
  z
    .string()
    .trim()
    .min(PAGE_CHARS.required, `Write at least one plain sentence: ${what}`)
    .max(ceilingOf(target))
    .describe(
      `${what} Plain text, shown to readers exactly as written; about ${target} characters. When there is nothing to say, one plain sentence saying so.`,
    );

/**
 * The sources of a hand-in: the files and line ranges the text rests on, each with the part of the page it backs (`lead` or a section's
 * field name). They become the page's links, each keeping the heading of its part, and are never written into the text. An answer that
 * cites one section lists only the files of that section.
 */
export const sourcesFieldFor = <const P extends readonly [string, ...string[]]>(parts: P) =>
  z
    .array(
      z.object({
        file: z
          .string()
          .min(1)
          .max(300)
          .describe(
            'The file the page rests on, relative to the project root, with forward slashes, as list_tree shows it.',
          ),
        start: z.number().int().min(1).max(10_000_000).describe('The first line (1-based).'),
        end: z
          .number()
          .int()
          .min(1)
          .max(10_000_000)
          .describe(`The last line (1-based, at most ${MAX_REF_LINES} lines after the first).`),
        part: z
          .enum(parts)
          .describe(
            `The part of the page this source backs: ${parts.join(', ')}. Name each part's own sources, so a reader of one part is pointed at the code behind it.`,
          ),
      }),
    )
    .max(MAX_SOURCES)
    .describe(
      `The files and line ranges the page rests on, at most ${MAX_SOURCES}, each with the part of the page it backs; an empty list when none apply. They are kept as the page's links and are never shown in the text.`,
    );

/** What submit_page takes: the page as prose, every section required. */
export const pageInput = z.object({
  lead: requiredText(
    'Two or three sentences saying what this functionality is and does, for someone who knows a little about software.',
    PAGE_CHARS.lead,
  ),
  does: requiredText(
    'What it does and what starts it, in the words of the business: who or what triggers it and what comes out.',
    PAGE_CHARS.section,
  ),
  how: requiredText(
    'How it goes, step by step as cause and effect: where it starts, what each part does and passes on, where it ends, and what happens when a step fails. Numbered steps are fine when things happen in order.',
    PAGE_CHARS.section,
  ),
  setsUp: requiredText(
    'What it sets up, reads and checks: what the starting points set up or register, the settings it reads, the checks it makes and what each accepts or rejects.',
    PAGE_CHARS.section,
  ),
  dependsOn: requiredText(
    'What it depends on and what depends on it: the other functionalities, outside systems and shared parts, by name.',
    PAGE_CHARS.section,
  ),
  sources: sourcesFieldFor(['lead', 'does', 'how', 'setsUp', 'dependsOn']),
});

export type PageInput = z.infer<typeof pageInput>;
/** One source of any page's hand-in; its part is the field name of a section of that page, or `lead`. */
export type PageSource = { file: string; start: number; end: number; part: string };

export interface BuiltPage {
  /** The page without a "Why it is this way" section: the app adds that one from the decision records. */
  text: string;
  /** The resolved sources, in order, without repeats. */
  links: NoteLink[];
  /** How many fenced code blocks the prose holds. They stay in the text. */
  codeBlocks: number;
  /** How many sources named no indexed file. The page is stored all the same. */
  unresolvedSources: number;
}

/** The file table: the line count of an indexed file, and every indexed path. */
export interface RefIndex {
  lines(rel: string): number | undefined;
  rels(): Iterable<string>;
}

/** The checks on a path that a reference never skips: a path that fails one is not resolved, not even by its ending. */
export function safeRefPath(p: string): boolean {
  return (
    p !== '' &&
    !p.startsWith('/') &&
    !/^[A-Za-z]:/.test(p) &&
    !p.includes('\\') &&
    !p.includes('\0') &&
    !p.split('/').includes('..')
  );
}

/**
 * The file range a source stands for (a link before it is given its section), or null when it names no indexed file. A range past the end of the file is cut to the file;
 * one longer than 120 lines is cut to 120. A path not in the index that is the ending of exactly one indexed path is taken as that
 * file. A range that starts after the end of the file is not a range of it: null. Nothing else is guessed.
 */
export function resolveRef(
  i: { file: string; start: number; end: number },
  index: RefIndex,
): Omit<NoteLink, 'section'> | null {
  const given = i.file.replace(/^(\.\/)+/, '');
  if (!safeRefPath(given)) return null;
  let path = given;
  let n = index.lines(path);
  if (n === undefined) {
    const tail = `/${given}`;
    const found: string[] = [];
    for (const rel of index.rels()) {
      if (rel.endsWith(tail)) found.push(rel);
      if (found.length > 1) break;
    }
    if (found.length !== 1) return null;
    path = found[0];
    n = index.lines(path);
  }
  if (n === undefined || n < 1 || i.start > n) return null;
  const start = i.start;
  const end = Math.min(Math.max(i.end, start), n, start + MAX_REF_LINES - 1);
  return { path, start, end };
}

/** One line of text: no control characters, no line breaks. */
export const plainLine = (s: string): string => clean(controlToSpace(s).replace(/\[[^\s[\]]*:[0-9][0-9\-–]*\]/g, ''));

/**
 * A block of prose: line breaks kept, other control characters removed, runs of blank lines made one. A line the writer starts with
 * `#` marks becomes plain text (the marks are removed), so a section cannot add a heading that the readers of a stored page
 * (`sectionsOf`, `withWhy`) would split on: the app puts every heading on itself.
 */
export const prose = (s: string): string =>
  s
    .replace(/\r\n?/g, '\n')
    .replace(/\p{Cc}/gu, (c) => (c === '\n' || c === '\t' ? c : ' '))
    .replace(/^([ \t]*)#{1,6}[ \t]+/gm, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/** Fenced code blocks in a text: the fences that open one. */
function countCodeBlocks(text: string): number {
  let fence: string | null = null;
  let n = 0;
  for (const line of text.split('\n')) {
    const f = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      if (f && f[1] === fence) fence = null;
    } else if (f) {
      fence = f[1];
      n += 1;
    }
  }
  return n;
}

/** A section of a built text: its field name in the hand-in, its heading line and the prose under it. */
export interface TextSection {
  name: string;
  heading: string;
  text: string;
  /** Sources that back this section alone: each becomes a link that carries this section's heading. */
  sources?: ReadonlyArray<{ file: string; start: number; end: number }>;
}

/**
 * The text a hand-in of sections stands for: the lead, then each section under its heading, in the order given. Every source goes to the link list when it resolves and is counted when it does not. A functionality page,
 * the settings page and the system page are all built here, so they are counted, trimmed and joined the same way.
 */
export function buildSections(
  lead: string,
  sections: readonly TextSection[],
  sources: readonly PageSource[],
  index: RefIndex,
): BuiltPage {
  const parts: string[] = [prose(lead)];
  for (const s of sections) {
    const body = prose(s.text ?? '');
    if (body !== '') parts.push(`${s.heading}\n${body}`);
  }
  const text = parts.join('\n\n');

  const seen = new Set<string>();
  const links: NoteLink[] = [];
  let unresolvedSources = 0;
  // The heading of each part, so a stored link keeps where in the page it belongs: the lead has no heading.
  const headingOf = new Map<string, string>([
    ['lead', ''],
    ...sections.map((s): [string, string] => [s.name, s.heading]),
  ]);
  for (const src of sources) {
    const ref = resolveRef(src, index);
    if (!ref) {
      unresolvedSources += 1;
      continue;
    }
    const section = headingOf.get(src.part) ?? '';
    const key = `${ref.path}:${ref.start}-${ref.end}:${section}`;
    if (seen.has(key)) continue;
    seen.add(key);
    links.push({ ...ref, section });
  }
  // A section that carries its own sources: each link keeps that section's heading, so a cited section lists only its own files.
  for (const s of sections) {
    for (const src of s.sources ?? []) {
      const ref = resolveRef(src, index);
      if (!ref) {
        unresolvedSources += 1;
        continue;
      }
      const key = `${ref.path}:${ref.start}-${ref.end}:${s.heading}`;
      if (seen.has(key)) continue;
      seen.add(key);
      links.push({ ...ref, section: s.heading });
    }
  }
  return { text, links, codeBlocks: countCodeBlocks(text), unresolvedSources };
}

/** The page the hand-in stands for: the lead, then each section under its heading, in the order of PAGE_HEADINGS. */
export function buildPage(input: PageInput, index: RefIndex): BuiltPage {
  return buildSections(
    input.lead,
    SECTION_ORDER.map((name) => ({ name, heading: PAGE_HEADINGS[name], text: input[name] })),
    input.sources,
    index,
  );
}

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
