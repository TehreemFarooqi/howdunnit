import { describe, expect, it } from 'vitest';
import { SYSTEM_PAGE_MAX_CHARS } from '../../../../src/main/brain/retrieve/select';
import { PAGE_CHARS, PAGE_LIMIT, ceilingOf, type RefIndex } from '../../../../src/main/brain/understand/page-text';
import {
  MAX_SETTINGS,
  SETTINGS_CHARS,
  SETTINGS_HEADINGS,
  SETTING_HEADING_PREFIX,
  SETTING_NAME_MAX,
  SETTING_TEXT_CHARS,
  buildSettingsPage,
  maxSettingsChars,
  settingsInput,
  type SettingsInput,
} from '../../../../src/main/brain/understand/settings-page';
import {
  SYSTEM_BOUND,
  SYSTEM_CHARS,
  SYSTEM_HEADINGS,
  buildSystemPage,
  maxSystemChars,
  systemInput,
  type SystemInput,
} from '../../../../src/main/brain/understand/system-page';
import { toolSchemas } from '../../../helpers/tool-schemas';
import { WHY_HEADING } from '../../../../src/main/brain/understand/page-limits';

const FILES = new Map([
  ['src/app.ts', 100],
  ['config/defaults.ts', 30],
]);
const index: RefIndex = { lines: (rel) => FILES.get(rel), rels: () => FILES.keys() };

const long = (s: string): string => `${s} `.padEnd(PAGE_CHARS.required + 5, '.');
const system = (over: Partial<SystemInput> = {}): SystemInput => ({
  lead: long('A service that sends parcels out.'),
  purpose: long('It exists so that shops can order parcels for customers.'),
  flow: long('An order is taken, then planned, then driven, then billed.'),
  parts: long('The api folder holds the routes.'),
  boundaries: long('The api talks to the database.'),
  running: long('It runs in a container.'),
  sources: [],
  ...over,
});
const settings = (over: Partial<SettingsInput> = {}): SettingsInput => ({
  lead: long('The settings of the service.'),
  settings: [
    { name: 'retry limit', text: long('The retry limit is read in the sender and defaults to three.'), sources: [] },
  ],
  invariants: long('Every job has an owner.'),
  conventions: long('Errors are logged once.'),
  sources: [],
  ...over,
});

describe('every system page the app builds', () => {
  it('has the heading of every section, because submit_system requires every section', () => {
    const lines = buildSystemPage(system(), index).text.split(/\r?\n/);
    for (const heading of Object.values(SYSTEM_HEADINGS)) expect(lines, heading).toContain(heading);
  });
});

describe('the system page hand-in', () => {
  it('requires every section and the sources list in the same hand-in, each a plain sentence at least', () => {
    expect(systemInput.safeParse({}).success).toBe(false);
    expect(systemInput.safeParse(system()).success).toBe(true);
    for (const field of ['lead', 'purpose', 'flow', 'parts', 'boundaries', 'running'] as const) {
      expect(systemInput.safeParse(system({ [field]: '' })).success, field).toBe(false);
      expect(systemInput.safeParse(system({ [field]: 'x'.repeat(PAGE_CHARS.required - 1) })).success, field).toBe(
        false,
      );
      expect(systemInput.safeParse({ ...system(), [field]: undefined }).success, `${field} missing`).toBe(false);
    }
    const schema = toolSchemas({
      submit_system: { description: 'd', inputSchema: systemInput, execute: () => '' } as never,
    })[0].inputSchema as { required: string[] };
    expect([...schema.required].sort()).toEqual([
      'boundaries',
      'flow',
      'lead',
      'parts',
      'purpose',
      'running',
      'sources',
    ]);
  });

  it('holds every limit, and a section with nothing to say holds one plain sentence', () => {
    expect(systemInput.safeParse(system({ parts: '' })).success).toBe(false);
    expect(systemInput.safeParse(system({ parts: 'Nothing more to say.' })).success).toBe(true);
    for (const f of ['lead', 'purpose', 'flow', 'parts', 'boundaries', 'running'] as const) {
      expect(
        systemInput.safeParse(system({ [f]: 'x'.repeat(ceilingOf(SYSTEM_CHARS[f]) + 1) })).success,
        `${f} over its ceiling`,
      ).toBe(false);
      expect(
        systemInput.safeParse(system({ [f]: 'x'.repeat(ceilingOf(SYSTEM_CHARS[f])) })).success,
        `${f} at its ceiling`,
      ).toBe(true);
      expect(systemInput.safeParse(system({ [f]: 'x'.repeat(SYSTEM_CHARS[f]) })).success, `${f} at its target`).toBe(
        true,
      );
    }
  });
});

describe('the system page built from a hand-in', () => {
  it('writes the lead with no heading, then every section in order under the five headings', () => {
    const b = buildSystemPage(system({ sources: [{ file: 'src/app.ts', start: 1, end: 5, part: 'flow' }] }), index);
    expect(b.text.split('\n').filter((l) => l.startsWith('## '))).toEqual(Object.values(SYSTEM_HEADINGS));
    expect(Object.values(SYSTEM_HEADINGS)).toEqual([
      '## What it is for',
      '## How it flows',
      '## The parts',
      '## What talks to what',
      '## How it is run and deployed',
    ]);
    expect(b.text.startsWith('A service that sends parcels out.')).toBe(true);
    expect(b.links).toEqual([{ path: 'src/app.ts', start: 1, end: 5, section: '## How it flows' }]);
    expect(b.unresolvedSources).toBe(0);
  });

  it('counts a source that names no file and keeps the page', () => {
    const b = buildSystemPage(
      system({
        sources: [
          { file: 'src/none.ts', start: 1, end: 2, part: 'flow' },
          { file: 'src/app.ts', start: 1, end: 2, part: 'flow' },
        ],
      }),
      index,
    );
    expect(b.text).toContain(SYSTEM_HEADINGS.parts);
    expect(b.unresolvedSources).toBe(1);
    expect(b.links).toHaveLength(1);
  });

  it('turns a heading a writer starts in a section into plain text', () => {
    const b = buildSystemPage(system({ flow: `${long('First')}\n## ${WHY_HEADING}\nBecause.` }), index);
    expect(b.text.split('\n').filter((l) => l.startsWith('## '))).toEqual(Object.values(SYSTEM_HEADINGS));
  });

  it('counts fenced code blocks and keeps them', () => {
    const b = buildSystemPage(system({ parts: '```\nnpm start\n```' }), index);
    expect(b.codeBlocks).toBe(1);
    expect(b.text).toContain('npm start');
  });

  it('a full hand-in fits the computed bound, and the bound fits what the notes keep of the system page', () => {
    const full = buildSystemPage(
      {
        lead: 'x'.repeat(ceilingOf(SYSTEM_CHARS.lead)),
        purpose: 'x'.repeat(ceilingOf(SYSTEM_CHARS.purpose)),
        flow: 'x'.repeat(ceilingOf(SYSTEM_CHARS.flow)),
        parts: 'x'.repeat(ceilingOf(SYSTEM_CHARS.parts)),
        boundaries: 'x'.repeat(ceilingOf(SYSTEM_CHARS.boundaries)),
        running: 'x'.repeat(ceilingOf(SYSTEM_CHARS.running)),
        sources: [],
      },
      index,
    );
    expect(full.text.length).toBeLessThanOrEqual(maxSystemChars());
    expect(maxSystemChars()).toBeLessThanOrEqual(SYSTEM_BOUND);
    expect(SYSTEM_BOUND % 500).toBe(0);
    expect(SYSTEM_BOUND - maxSystemChars()).toBeLessThan(500);
    expect(SYSTEM_BOUND).toBeLessThanOrEqual(SYSTEM_PAGE_MAX_CHARS);
  });
});

describe('the settings page', () => {
  const entry = (name: string, over: Partial<SettingsInput['settings'][number]> = {}) => ({
    name,
    text: long(`The ${name} setting changes the sender.`),
    sources: [],
    ...over,
  });

  it('requires every part, a list of named entries with text, and the sources list in the same hand-in', () => {
    expect(settingsInput.safeParse({}).success).toBe(false);
    expect(settingsInput.safeParse(settings()).success).toBe(true);
    for (const field of ['lead', 'invariants', 'conventions'] as const) {
      expect(settingsInput.safeParse(settings({ [field]: '' })).success, field).toBe(false);
      expect(settingsInput.safeParse(settings({ [field]: 'x'.repeat(PAGE_CHARS.required - 1) })).success, field).toBe(
        false,
      );
    }
    expect(settingsInput.safeParse(settings({ settings: [] })).success).toBe(false);
    expect(settingsInput.safeParse(settings({ settings: [{ ...entry('a'), name: '' }] })).success).toBe(false);
    expect(settingsInput.safeParse(settings({ settings: [{ ...entry('a'), text: '' }] })).success).toBe(false);
    expect(
      settingsInput.safeParse({ ...settings(), settings: [{ text: long('No name.'), sources: [] }] }).success,
    ).toBe(false);
    expect(
      settingsInput.safeParse(
        settings({ settings: Array.from({ length: MAX_SETTINGS + 1 }, (_, i) => entry(`s${i}`)) }),
      ).success,
    ).toBe(false);
    const schema = toolSchemas({
      submit_settings: { description: 'd', inputSchema: settingsInput, execute: () => '' } as never,
    })[0].inputSchema as { required: string[] };
    expect([...schema.required].sort()).toEqual(['conventions', 'invariants', 'lead', 'settings', 'sources']);
  });

  it('refuses entries whose texts together are over the budget', () => {
    const over = Array.from({ length: 11 }, (_, i) =>
      entry(`s${i}`, { text: 'x'.repeat(ceilingOf(SETTING_TEXT_CHARS)) }),
    );
    expect(settingsInput.safeParse(settings({ settings: over })).success).toBe(false);
    expect(settingsInput.safeParse(settings({ settings: over.slice(0, 10) })).success).toBe(true);
  });

  it('takes top-level sources for the lead, invariants and conventions only', () => {
    const src = (part: string) => [{ file: 'config/defaults.ts', start: 1, end: 2, part }];
    for (const part of ['lead', 'invariants', 'conventions'])
      expect(settingsInput.shape.sources.safeParse(src(part)).success, part).toBe(true);
    expect(settingsInput.shape.sources.safeParse(src('settings')).success).toBe(false);
  });

  it('writes the lead, one Setting section per entry in order, then What holds everywhere and Shared ways of working', () => {
    const b = buildSettingsPage(
      settings({
        settings: [
          entry('retry limit', { sources: [{ file: 'config/defaults.ts', start: 1, end: 9 }] }),
          entry('timeout', { sources: [{ file: 'src/app.ts', start: 4, end: 6 }] }),
        ],
        sources: [{ file: 'src/app.ts', start: 1, end: 2, part: 'invariants' }],
      }),
      index,
    );
    expect(b.text.split('\n').filter((l) => l.startsWith('## '))).toEqual([
      '## Setting: retry limit',
      '## Setting: timeout',
      '## What holds everywhere',
      '## Shared ways of working',
    ]);
    expect(Object.values(SETTINGS_HEADINGS)).toEqual(['## What holds everywhere', '## Shared ways of working']);
    expect(b.links).toEqual([
      { path: 'src/app.ts', start: 1, end: 2, section: '## What holds everywhere' },
      { path: 'config/defaults.ts', start: 1, end: 9, section: '## Setting: retry limit' },
      { path: 'src/app.ts', start: 4, end: 6, section: '## Setting: timeout' },
    ]);
  });

  it('makes a heading of a name on one line without hashes, capped, and keeps two equal names apart', () => {
    const b = buildSettingsPage(
      settings({
        settings: [entry('## evil\nname # x'), entry('a'.repeat(SETTING_NAME_MAX)), entry('Same'), entry('same')],
      }),
      index,
    );
    const heads = b.text
      .split('\n')
      .filter((l) => l.startsWith('## '))
      .slice(0, 4);
    expect(heads[0]).toBe('## Setting: evil name x');
    expect(heads[1].length).toBe(SETTING_HEADING_PREFIX.length + SETTING_NAME_MAX);
    expect(heads[2]).toBe('## Setting: Same');
    expect(heads[3]).toBe('## Setting: same (2)');
  });

  it('counts a source that names no indexed file and a code block, and cuts nothing', () => {
    const b = buildSettingsPage(
      settings({
        conventions: '```\nlog(x)\n```',
        settings: [entry('a', { sources: [{ file: 'nowhere.ts', start: 1, end: 2 }] })],
        sources: [{ file: 'nowhere.ts', start: 1, end: 2, part: 'lead' }],
      }),
      index,
    );
    expect(b.unresolvedSources).toBe(2);
    expect(b.codeBlocks).toBe(1);
    expect(b.text).toContain('log(x)');
  });

  it('a full hand-in fits the page limit the notes keep of a page', () => {
    const per = Math.floor(ceilingOf(SETTINGS_CHARS.settings) / MAX_SETTINGS);
    const full = buildSettingsPage(
      {
        lead: 'x'.repeat(ceilingOf(SETTINGS_CHARS.lead)),
        settings: Array.from({ length: MAX_SETTINGS }, (_, i) => ({
          name: `${i}`.padEnd(SETTING_NAME_MAX, 'n'),
          text: 'x'.repeat(per),
          sources: [],
        })),
        invariants: 'x'.repeat(ceilingOf(SETTINGS_CHARS.invariants)),
        conventions: 'x'.repeat(ceilingOf(SETTINGS_CHARS.conventions)),
        sources: [],
      },
      index,
    );
    expect(full.text.length).toBeLessThanOrEqual(maxSettingsChars());
    expect(maxSettingsChars()).toBeLessThanOrEqual(PAGE_LIMIT);
  });
});
