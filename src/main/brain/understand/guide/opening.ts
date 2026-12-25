import { createHash } from 'node:crypto';
import type { GuidePart } from '../../model/guide';
import { clean } from '../../model/text';
import { MAX_TOPICS } from '../map';

// Reads the opening of the guide: "# The whole system", then "# The parts" with "### name", "People say:", "In the code:" and
// "Files:". The reply is model text about untrusted files: every list and line taken out of it is bounded here.

const MAX_SAYS = 8;
const SAY_CHARS = 60;
const MAX_NAMES = 30;
const MAX_FILES = 30;
const TITLE_CHARS = 80;
/** The most characters read of one line of a part; more than the longest line a real opening has had. */
const LINE_CHARS = 4_000;
/** Ids a part cannot take: the two other notes of the tree. */
const TAKEN = ['system', 'settings'];

export interface Opening {
  /** The first chapter, which tells the whole system, without its heading. */
  whole: string;
  parts: GuidePart[];
}

/** Marks a title may be written with, and what may close it. */
const TITLE_MARKS = /["'`*\u2018\u2019\u201c\u201d]/g;
const CLOSING = ' .:;,!?\u2026';

/** A title as it is compared, so that a reply that writes it a little differently still names it. */
export function titleKey(title: string): string {
  const bare = clean(title.replace(TITLE_MARKS, '')).toLowerCase();
  let end = bare.length;
  while (end > 0 && CLOSING.includes(bare[end - 1])) end--;
  return bare.slice(0, end);
}

/** A letter the id has no way to write. */
const FOREIGN = /(?![a-z])\p{L}/iu;

/** An id from the title alone, so that a part keeps it wherever it stands in the list. */
function idOf(title: string, used: Set<string>): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 36)
    .replace(/^-|-$/g, '');
  // Where letters were left out, a hash of the whole title tells it apart.
  const hashed = !slug || FOREIGN.test(title);
  const base = hashed
    ? `${slug.slice(0, 26).replace(/-$/, '') || 'part'}-${createHash('sha1').update(titleKey(title)).digest('hex').slice(0, 8)}`
    : slug;
  let id = TAKEN.includes(base) ? `${base}-part` : base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  used.add(id);
  return id;
}

/** A path of a "Files:" line as it is asked for. */
const pathOf = (written: string): string => written.replaceAll('\\', '/').replace(/^\.\//, '');

const FILES_LINE = /^(\s*(?:\*\*)?Files:(?:\*\*)?)(.*)$/;

/**
 * The text with every file of a "Files:" line as the index spells it, where the index holds it under another spelling.
 * The files of a part are found by their spelling when a question is answered. A file it does not hold stays as written.
 */
export function spelled(text: string, held: (path: string) => string | undefined): string {
  return text
    .split('\n')
    .map((line) => {
      const field = line.length <= LINE_CHARS && FILES_LINE.exec(line);
      if (!field) return line;
      const entries = field[2].split(',').map((entry) => {
        const written = entry.replaceAll('`', '').split(' (')[0].trim();
        const found = held(pathOf(written));
        return found === undefined || found === written ? entry : entry.replace(written, () => found);
      });
      return field[1] + entries.join(',');
    })
    .join('\n');
}

/** The text without these files in its "Files:" lines. */
export function unlisted(text: string, gone: ReadonlySet<string>): string {
  return text
    .split('\n')
    .map((line) => {
      const field = line.length <= LINE_CHARS && FILES_LINE.exec(line);
      if (!field) return line;
      const entries = field[2].split(',');
      const left = entries.filter((e) => !gone.has(pathOf(e.replaceAll('`', '').split(' (')[0].trim())));
      return left.length === entries.length ? line : field[1] + left.join(',');
    })
    .join('\n');
}

const listed = (value: string, by: string, max: number): string[] =>
  value
    .split(by, max * 2)
    .map((v) => clean(v.replaceAll('`', '')))
    .filter((v) => v !== '')
    .slice(0, max);

/** `held` gives the index's own spelling of a path, or undefined for a file it does not hold. */
export function readOpening(text: string, held: (path: string) => string | undefined): Opening {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.trim() === '# The parts');
  const whole = lines
    .slice(0, at < 0 ? lines.length : at)
    .filter((l) => l.trim() !== '# The whole system')
    .join('\n')
    .trim();
  const parts: GuidePart[] = [];
  if (at < 0) return { whole, parts };
  const titles = new Set<string>();
  const used = new Set<string>();
  let part: GuidePart | undefined;
  for (let i = at + 1; i < lines.length; i++) {
    const line = lines[i].slice(0, LINE_CHARS).trim();
    if (line.startsWith('### ')) {
      part = undefined;
      const title = clean(line.slice(4).replaceAll('"', "'"), TITLE_CHARS).trim();
      const key = titleKey(title);
      if (key === '' || titles.has(key) || parts.length >= MAX_TOPICS) continue;
      titles.add(key);
      part = { id: idOf(title, used), title, says: [], inCode: [], files: [] };
      parts.push(part);
      continue;
    }
    if (!part) continue;
    const field = /^(?:\*\*)?(People say|In the code|Files):(?:\*\*)?(.*)$/.exec(line);
    if (!field) continue;
    const value = field[2];
    if (field[1] === 'People say') part.says = listed(value, ';', MAX_SAYS).map((v) => v.slice(0, SAY_CHARS).trim());
    else if (field[1] === 'In the code') part.inCode = listed(value, ',', MAX_NAMES);
    else {
      const files = listed(value, ',', MAX_FILES)
        .map((v) => held(pathOf(v.split(' (')[0].trim())))
        .filter((v): v is string => v !== undefined);
      part.files = [...new Set(files)];
    }
  }
  return { whole, parts };
}
