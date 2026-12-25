import { gitBlame, gitChangedBetween, gitHead, runGit, type BlamedLine, type GitRunner } from './git';
import { cutLine } from './pieces/cut';
import { REDACTION_MARK } from './redact';
import type { LineCommit } from './store/line-commits';
import type { Store } from './store';

// Which commit last changed which lines of each product file, kept as line numbers and commit ids. Git reads the lines of
// the commit checked out; the index holds the file as it was read, which may have lines of its own that are not committed.
// Lines that are the same from the start keep their numbers, those that are the same up to the end are moved by the
// difference in length, and what lies between is left out.

const HEAD_KEY = 'line-head';
/** The files whose history a commit changed up to that head and that were not asked since. */
const DUE_KEY = 'line-due';
/** Files asked side by side. */
const AT_ONCE = 4;
/** Files gone through before the loop is given back. */
const PASS_FILES = 100;
/** The longest one pass asks git; what is left is asked by the next. */
const PASS_MS = 15 * 60_000;

export interface LineHistoryOptions {
  runner?: GitRunner;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  /** The longest the pass goes on starting calls. */
  limitMs?: number;
}

/** A file's lines as the index stores them, or none when it has no piece outside tests. */
function indexedLines(store: Store, rel: string): string[] {
  const lines: string[] = [];
  for (const piece of store.pieces.ofFile(rel)) {
    if (piece.kind === 'test') continue;
    piece.text.split('\n').forEach((line, at) => (lines[piece.l0 - 1 + at] = line));
  }
  return Array.from(lines, (line) => line ?? '');
}

/** The runs of the indexed lines that the committed lines account for. */
function runsOf(blamed: readonly BlamedLine[], lines: readonly string[]): LineCommit[] {
  if (blamed.length === 0) return [];
  blamed[0].text = blamed[0].text.replace(/^\uFEFF/, '');
  // A line that was redacted cannot be compared, and stands for the line it was.
  const same = (i: number, j: number): boolean => lines[i] === cutLine(blamed[j].text) || REDACTION_MARK.test(lines[i]);
  const most = Math.min(lines.length, blamed.length);
  let start = 0;
  while (start < most && same(start, start)) start++;
  let end = 0;
  while (end < most - start && same(lines.length - 1 - end, blamed.length - 1 - end)) end++;

  const out: LineCommit[] = [];
  const add = (line: number, sha: string): void => {
    const last = out[out.length - 1];
    if (last?.sha === sha && last.l1 === line - 1) last.l1 = line;
    else out.push({ l0: line, l1: line, sha });
  };
  for (let j = 0; j < start; j++) add(j + 1, blamed[j].sha);
  for (let j = blamed.length - end; j < blamed.length; j++) add(j + 1 + lines.length - blamed.length, blamed[j].sha);
  return out;
}

/**
 * Asks git about every file that is due: those whose content no lines were kept for, and those a commit changed since they
 * were asked, as the history can change while the files stay the same. That a file was asked is kept also when there is
 * nothing to say of it (not committed, git fails on it). What a pass did stays when it is stopped or reaches its time limit,
 * and the next one asks for the rest. Does nothing outside a repository; rejects when stopped.
 */
export async function updateLineHistory(store: Store, root: string, o: LineHistoryOptions = {}): Promise<void> {
  const runner = o.runner ?? runGit;
  const head = await gitHead(root, runner);
  if (head === undefined) return;
  const last = store.meta.get(HEAD_KEY);
  const changed =
    last === undefined || last === head ? new Set<string>() : await gitChangedBetween(root, last, head, runner);
  const asked = store.lineCommits.hashes();
  const files = store.fileTable.contentHashes();
  const waiting = new Set(JSON.parse(store.meta.get(DUE_KEY) ?? '[]') as string[]);
  // Not known what changed: every file that was asked is asked again.
  const moved = new Set(files.map((f) => f.rel).filter((rel) => !changed || changed.has(rel) || waiting.has(rel)));
  const keepDue = (): void => store.meta.set(DUE_KEY, JSON.stringify([...moved]));
  // Kept before the first file is asked, so that a pass that ends early leaves what it did and what it did not.
  store.atomically(() => {
    keepDue();
    store.meta.set(HEAD_KEY, head);
  });
  const due = files
    .filter((f) => moved.has(f.rel) || asked.get(f.rel) !== f.hash)
    .sort((a, b) => Number(asked.get(a.rel) === a.hash) - Number(asked.get(b.rel) === b.hash));
  const end = Date.now() + (o.limitMs ?? PASS_MS);

  let next = 0;
  let done = 0;
  const work = async (): Promise<void> => {
    while (next < due.length && Date.now() < end) {
      o.signal?.throwIfAborted();
      const at = next++;
      if (at % PASS_FILES === 0) await new Promise<void>((resolve) => setImmediate(resolve));
      const { rel, hash } = due[at];
      const lines = indexedLines(store, rel);
      let runs: LineCommit[] = [];
      if (lines.length > 0) {
        try {
          runs = runsOf(await gitBlame(root, head, rel, runner, o.signal), lines);
        } catch {
          o.signal?.throwIfAborted();
        }
      }
      store.lineCommits.replaceOfFile(rel, hash, runs);
      moved.delete(rel);
      o.onProgress?.(++done, due.length);
    }
  };
  // Every call has ended before this returns, so that nothing writes once the caller closes the index.
  const ended = await Promise.allSettled(Array.from({ length: AT_ONCE }, work));
  keepDue();
  o.signal?.throwIfAborted();
  const failed = ended.find((e) => e.status === 'rejected');
  if (failed) throw failed.reason;
}
