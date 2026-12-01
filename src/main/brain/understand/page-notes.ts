import { z } from 'zod';
import { clean, controlToSpace } from '../model/text';

// The notes a page's writer takes while it traces a functionality. The writer reads
// the code step by step and records, at each step, what the step does in each case, its defaults and fallbacks, what happens when something
// fails or is missing, and what it passes on, with the lines the note rests on. The app keeps the notes outside the conversation, for the
// run only, and hands them back in full when the page is written, so the page does not depend on the writer remembering a long read. Notes
// are model output about untrusted code: they are size-limited, stripped of control characters and fenced as data when they are handed on.
// The notes, as the writing run was given them, are kept with the page (page-run.ts, `page-notes:<page id>`), so a wrong page can be
// traced back to its notes or its writing; they go when the page goes.

/** The most characters of one note. */
export const MAX_NOTE_CHARS = 1500;
/** The most characters of the step a note is about. */
export const MAX_STEP_CHARS = 200;
/** The most notes one page takes, over all of its trace runs. */
export const MAX_NOTES = 120;
/** A functionality whose code handed over is longer than this (characters) is traced by one run per group of starting points. */
export const SPLIT_CODE_CHARS = 80_000;
/** The most trace runs of one page. */
export const MAX_TRACE_RUNS = 4;

export const noteInput = z.object({
  step: z
    .string()
    .min(1)
    .max(MAX_STEP_CHARS)
    .describe('The step this note is about, in a few words: what happens here.'),
  note: z
    .string()
    .min(1)
    .max(MAX_NOTE_CHARS)
    .describe(
      'Plain prose: what the step does in each case it handles, its defaults and fallbacks, what happens when it fails or when something is missing, and what it passes on.',
    ),
  file: z.string().min(1).max(300).describe('The file the note rests on, as the tools show its path.'),
  start: z.number().int().min(1).max(10_000_000).describe('The first line the note rests on.'),
  end: z.number().int().min(1).max(10_000_000).describe('The last line the note rests on.'),
});
export type NoteInput = z.infer<typeof noteInput>;

export const doneTracingInput = z.object({});

export interface PageNote {
  step: string;
  text: string;
  file: string;
  start: number;
  end: number;
}

const plain = (s: string): string =>
  controlToSpace(s)
    .replace(/[ \t]+/g, ' ')
    .trim();
const oneLine = (s: string): string => clean(s);

/** The path as the file table writes it: forward slashes, no leading "./". */
const normalize = (p: string): string => p.replace(/\\/g, '/').replace(/^(\.\/)+/, '');

/** The notes of one trace run, in the order the writer took them. */
export class NoteBook {
  private readonly list: PageNote[] = [];
  private finished = false;

  constructor(
    private readonly max: number,
    /** The number of lines of an indexed file, or undefined for a path the index does not hold. */
    private readonly lines: (rel: string) => number | undefined,
  ) {}

  /** Takes a note, or answers why it was not taken so the writer can correct it. */
  add(input: NoteInput): string {
    if (this.list.length >= this.max)
      return `This page takes at most ${this.max} notes and they are used up. Call done_tracing.`;
    const file = normalize(input.file);
    const total = this.lines(file);
    if (total === undefined)
      return 'No indexed file at that path, so the note was not taken. Use the path as list_tree shows it.';
    if (input.end < input.start) return 'The end line is before the start line, so the note was not taken.';
    if (input.start > total) return `${file} has ${total} lines, so the note was not taken.`;
    const step = oneLine(input.step);
    const text = plain(input.note);
    if (step === '' || text === '') return 'The step and the note need some text, so the note was not taken.';
    this.list.push({ step, text, file, start: input.start, end: Math.min(input.end, total) });
    return `Noted (${this.list.length} of ${this.max}).`;
  }

  /** Marks the trace as done by the writer. */
  done(): string {
    this.finished = true;
    return 'The trace is recorded. Reply with one short sentence.';
  }

  get notes(): readonly PageNote[] {
    return this.list;
  }

  get ended(): boolean {
    return this.finished;
  }
}

/** The notes of every run, in order, as the text the writing run is given: numbered, each with its step, lines and prose. */
export function renderNotes(notes: readonly PageNote[]): string {
  return notes.map((n, i) => `${i + 1}. ${n.step} (${n.file}:${n.start}-${n.end})\n${n.text}`).join('\n\n');
}

/** A part of what a functionality does, to be traced by one run: a starting function with the files its walk reaches, or a file with no starting function. */
export interface FlowPart {
  /** The outline's line for the starting function; null for a part that is only files. */
  head: string | null;
  files: string[];
}

export interface TraceGroup {
  /** The starting functions of this group, as the outline writes them; empty for a group of files that no starting function leads to. */
  roots: string[];
  /** The files of the functionality this group's parts reach, in order, whole: none is cut by the depth or the length of the outline. */
  files: string[];
}

/**
 * Splits the parts of a functionality into at most `maxGroups` groups of consecutive parts that hold about the same amount of code: the
 * groups are as even as consecutive grouping allows (the largest group is the smallest it can be). A file that two parts reach is counted
 * in the first and listed in both. `sizeOf` is the code a file takes when it is handed over; when nothing has a size, parts are counted.
 */
export function groupBySize(
  parts: readonly FlowPart[],
  sizeOf: (rel: string) => number,
  maxGroups: number,
): TraceGroup[] {
  if (parts.length === 0) return [];
  const counted = new Set<string>();
  let weights = parts.map((p) => {
    let w = 0;
    for (const f of p.files) {
      if (counted.has(f)) continue;
      counted.add(f);
      w += Math.max(0, sizeOf(f));
    }
    return w;
  });
  if (weights.every((w) => w === 0)) weights = weights.map(() => 1);
  const wanted = Math.max(1, Math.min(maxGroups, parts.length));
  // The smallest capacity with which consecutive parts fill at most `wanted` groups.
  const needs = (cap: number): number => {
    let n = 1;
    let acc = 0;
    for (const w of weights) {
      if (acc > 0 && acc + w > cap) {
        n += 1;
        acc = 0;
      }
      acc += w;
    }
    return n;
  };
  let low = Math.max(...weights);
  let high = weights.reduce((a, b) => a + b, 0);
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (needs(mid) <= wanted) high = mid;
    else low = mid + 1;
  }
  const out: Array<{ roots: string[]; files: string[] }> = [];
  let acc = 0;
  parts.forEach((p, i) => {
    if (out.length === 0 || (acc > 0 && acc + weights[i] > low)) {
      out.push({ roots: [], files: [] });
      acc = 0;
    }
    acc += weights[i];
    const g = out[out.length - 1];
    if (p.head !== null) g.roots.push(p.head);
    for (const f of p.files) if (!g.files.includes(f)) g.files.push(f);
  });
  return out;
}
