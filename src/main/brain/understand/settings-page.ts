import { z } from 'zod';
import {
  MAX_REF_LINES,
  PAGE_CHARS,
  buildSections,
  ceilingOf,
  maxSectionedChars,
  plainLine,
  requiredText,
  sourcesFieldFor,
  type BuiltPage,
  type RefIndex,
} from './page-text';

// The settings page (the page of the notes with the id `settings`): the settings the project reads, each with what it changes, its default and where the
// code reads it; what holds everywhere; and the ways of working the code shares (naming, error handling, retries,
// logging). It is written like a functionality page: handed in once as prose, joined by the app under its own headings, with the same
// source resolution, code-block counting and redaction last (see page-text.ts). It has no "Why it is this way" section.

/** The length targets of the lead, of all the setting entries together, and of each of the other two sections. */
export const SETTINGS_CHARS = {
  lead: PAGE_CHARS.lead,
  settings: 4_000,
  invariants: PAGE_CHARS.section,
  conventions: PAGE_CHARS.section,
} as const;

/** The most settings one page lists, and the longest name, the target length of one entry's text and the most sources one entry names. */
export const MAX_SETTINGS = 40;
export const SETTING_NAME_MAX = 80;
export const SETTING_TEXT_CHARS = 400;
export const MAX_SETTING_SOURCES = 6;

/** Each setting is a section of its own under this heading start; the lead comes first and has no heading. */
export const SETTING_HEADING_PREFIX = '## Setting: ';

/** The headings of the two sections that follow the settings, in order. */
export const SETTINGS_HEADINGS = {
  invariants: '## What holds everywhere',
  conventions: '## Shared ways of working',
} as const;

type SectionName = keyof typeof SETTINGS_HEADINGS;
const SECTION_ORDER: readonly SectionName[] = ['invariants', 'conventions'];

const settingEntry = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(SETTING_NAME_MAX)
    .describe(
      'The name of the setting as the code knows it, on one line and short. It becomes the heading of its section, so a reader looking for this setting finds it by name.',
    ),
  text: requiredText(
    'What this setting changes in what the system does, its default and where the code reads it.',
    SETTING_TEXT_CHARS,
  ),
  sources: z
    .array(
      z.object({
        file: z
          .string()
          .min(1)
          .max(300)
          .describe(
            'A file that reads or defines this setting, relative to the project root, with forward slashes, as list_tree shows it.',
          ),
        start: z.number().int().min(1).max(10_000_000).describe('The first line (1-based).'),
        end: z
          .number()
          .int()
          .min(1)
          .max(10_000_000)
          .describe(`The last line (1-based, at most ${MAX_REF_LINES} lines after the first).`),
      }),
    )
    .max(MAX_SETTING_SOURCES)
    .describe(
      `The files and line ranges where the code reads or defines this setting, at most ${MAX_SETTING_SOURCES}; an empty list when none apply. An answer that cites this one setting points at these files and no others, so list only the code behind this setting.`,
    ),
});

/** What submit_settings takes: every part is required. */
export const settingsInput = z.object({
  lead: requiredText(
    'Two or three sentences saying what the settings of this system are and where they come from.',
    SETTINGS_CHARS.lead,
  ),
  settings: z
    .array(settingEntry)
    .min(1)
    .max(MAX_SETTINGS)
    .superRefine((entries, ctx) => {
      const total = entries.reduce((n, e) => n + e.text.length, 0);
      if (total > ceilingOf(SETTINGS_CHARS.settings))
        ctx.addIssue({
          code: 'custom',
          message: `The setting entries are ${total} characters together; keep them to about ${SETTINGS_CHARS.settings} (at most ${ceilingOf(SETTINGS_CHARS.settings)}).`,
        });
    })
    .describe(
      `The settings the system reads, one entry each, in the order a reader should meet them: its name, what it changes, its default and where the code reads it (found with the search tool), and the code that backs it. At most ${MAX_SETTINGS} entries and about ${SETTINGS_CHARS.settings} characters of text altogether, so spend the room on the settings that decide behaviour.`,
    ),
  invariants: requiredText('What holds everywhere in the system, where the code shows it.', SETTINGS_CHARS.invariants),
  conventions: requiredText(
    'The ways of working the code shares: naming, error handling, retries, logging, where the code has them.',
    SETTINGS_CHARS.conventions,
  ),
  sources: sourcesFieldFor(['lead', 'invariants', 'conventions']),
});

export type SettingsInput = z.infer<typeof settingsInput>;

/** A setting's name as a heading: one line, no `#`, trimmed and capped. */
function headingName(name: string, n: number): string {
  const plain = plainLine(name.replace(/#/g, '')).slice(0, SETTING_NAME_MAX).trim();
  return plain === '' ? `setting ${n + 1}` : plain;
}

/** The settings page the hand-in stands for: the lead, one section per setting in the order given, then the other two sections. */
export function buildSettingsPage(input: SettingsInput, index: RefIndex): BuiltPage {
  const used = new Map<string, number>();
  const entries = input.settings.map((e, i) => {
    const base = headingName(e.name, i);
    const seen = (used.get(base.toLowerCase()) ?? 0) + 1;
    used.set(base.toLowerCase(), seen);
    // Two settings with one name still get headings of their own, so each keeps its own sources.
    const name = seen === 1 ? base : `${base} (${seen})`;
    return { name: `setting:${i}`, heading: `${SETTING_HEADING_PREFIX}${name}`, text: e.text, sources: e.sources };
  });
  return buildSections(
    input.lead,
    [...entries, ...SECTION_ORDER.map((name) => ({ name, heading: SETTINGS_HEADINGS[name], text: input[name] }))],
    input.sources,
    index,
  );
}

/** The most characters of the setting sections: every entry's heading at its longest, and all the entry texts at their total ceiling. */
function maxSettingEntriesChars(textTotal: number): number {
  return MAX_SETTINGS * (SETTING_HEADING_PREFIX.length + SETTING_NAME_MAX + 4 + 1 + 2) + textTotal;
}

/** The most characters a settings page built from a full hand-in can have, computed from the ceilings. */
export function maxSettingsChars(): number {
  return (
    maxSectionedChars(
      ceilingOf(SETTINGS_CHARS.lead),
      SECTION_ORDER.map((s) => ({ heading: SETTINGS_HEADINGS[s], max: ceilingOf(SETTINGS_CHARS[s]) })),
    ) + maxSettingEntriesChars(ceilingOf(SETTINGS_CHARS.settings))
  );
}

/** The length the settings page is aimed at: the same sum over the targets. Measurements count against it. */
export function targetSettingsChars(): number {
  return (
    maxSectionedChars(
      SETTINGS_CHARS.lead,
      SECTION_ORDER.map((s) => ({ heading: SETTINGS_HEADINGS[s], max: SETTINGS_CHARS[s] })),
    ) + maxSettingEntriesChars(SETTINGS_CHARS.settings)
  );
}
