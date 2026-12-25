import type { Batch } from './batches';

// What the model wrote for a batch of files. Its lines do not always begin the same way, so every form seen is accepted, and
// the caller learns how many lines could not be read. The reply is model output: untrusted text.

export interface Place {
  rel: string;
  l0: number;
  l1: number;
  says: string;
  asks: string[];
}

export interface Reply {
  places: Place[];
  /** Lines that said something and could not be read. */
  bad: number;
}

/** "3 12-15 | says | question", also as "file 3 12-15", "3 | 12-15" or "3: 12-15". */
const WITH_FILE =
  // eslint-disable-next-line regexp/no-super-linear-backtracking -- Tried on a line with its blanks made one: 1 ms at 30,000 characters.
  /^(?:file\s*)?(\d+)\s*[|:,.]?\s+(?:lines?\s*)?(\d+)(?:\s*[-–]\s*(\d+))?(?:\s*,\s*\d+(?:\s*[-–]\s*\d+)?)*\s*\|\s*(.+)$/i;
/** Without the file, under a heading that names it. */
// eslint-disable-next-line regexp/no-super-linear-backtracking -- Tried on a line with its blanks made one: 1 ms at 30,000 characters.
const WITHOUT_FILE = /^(?:lines?\s*)?(\d+)(?:\s*[-–]\s*(\d+))?\s*\|\s*(.+)$/i;
// eslint-disable-next-line regexp/no-super-linear-backtracking -- Not tried on a line of HEADING_CHARS or more.
const HEADING = /^(?:[=#]+\s*)?(?:file\s*)?(\d+)\s*[:.)]?\s*(?:[=#]*|[^|]*\.[a-z]+[^|]*)$/i;
/** A heading is short; the expression above is not tried on a longer line. */
const HEADING_CHARS = 200;
/** A sentence shorter than this says nothing. */
const SAYS_CHARS = 12;

/** A place is kept only within the lines of its file that the batch showed; any other numbers are a line not read. */
export function readReply(answer: string, { files, shown }: Pick<Batch, 'files' | 'shown'>): Reply {
  const places: Place[] = [];
  let bad = 0;
  let current = files.length === 1 ? 1 : 0;
  for (const raw of answer.split('\n')) {
    // Runs of blanks are made one first: the expressions would otherwise try every way of sharing them out.
    const line = raw
      .replace(/^[\s*\-•>]+/, '')
      .replace(/[*`]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!line) continue;
    const heading = line.length < HEADING_CHARS && !line.includes('|') ? HEADING.exec(line) : null;
    if (heading && files[Number(heading[1]) - 1]) {
      current = Number(heading[1]);
      continue;
    }
    const full = WITH_FILE.exec(line);
    const short = full ? null : WITHOUT_FILE.exec(line);
    const found = full ? full.slice(1) : short ? [String(current), ...short.slice(1)] : null;
    if (!found) {
      bad++;
      continue;
    }
    const [file, from, to, rest] = found;
    const rel = files[Number(file) - 1];
    const [says, ...asks] = rest.split('|').flatMap((part) => part.trim() || []);
    const lines = shown[Number(file) - 1];
    const l0 = Number(from);
    const l1 = Number(to ?? from);
    if (
      !rel ||
      says === undefined ||
      says.length < SAYS_CHARS ||
      !(lines.first <= l0 && l0 <= l1 && l1 <= lines.last)
    ) {
      bad++;
      continue;
    }
    current = Number(file);
    places.push({ rel, l0, l1, says, asks });
  }
  return { places, bad };
}

/** True when the reply can be kept: something was read, and at most a quarter as many lines were not. */
export const isReadable = (reply: Reply): boolean => reply.places.length > 0 && reply.bad <= reply.places.length / 4;
