import { titleKey } from './opening';

// The reply that writes single paragraphs of the guide again: "=== 3 same", "=== 3 drop" or "=== 3 new" with the new
// paragraph under it, "=== add to: <part>", "=== new part: <name>" and "=== nothing to add". A header is read with the marks
// models put around it. It is model text about untrusted files: it is gone through once, and what it may hold is counted. A
// block that cannot be read answers nothing, so its paragraph keeps the old text; so does a line that begins with "==="
// outside a code block and is no header.

export type Answer = { kind: 'same' } | { kind: 'drop' } | { kind: 'new'; text: string };

export interface RefreshReply {
  /** By the number that was asked. */
  answers: Map<number, Answer>;
  /** New paragraphs for a part, by the name the reply gives it. */
  additions: Array<{ part: string; text: string }>;
  /** A new part: the lines of its entry in the list of parts, and its paragraphs. */
  parts: Array<{ title: string; fields: string; text: string }>;
  nothing: boolean;
}

const MAX_BLOCKS = 2_000;
const MAX_NEW = 20;
const TITLE_CHARS = 80;
const HEADER =
  /^===[ \t]*(?:(\d{1,6})\*{0,3}[.:]?\*{0,3}(?:[ \t]+(same|drop|new)[.:]?)?|add to:(.+)|new part:(.+)|(nothing to add)\.?)$/i;
/** What a model puts before a header. */
const BEFORE_HEADER = /^[#* \t]+/;
const AFTER_HEADER = '* \t\r';
const FENCE = /^(?:```|~~~)/;
const BARE_FENCE = /^(?:`{3,}|~{3,})$/;
const FIELD = /^(?:\*\*)?(People say|In the code|Files):/;
/** A block that says no more than a verdict: the word, with or without punctuation. Only a short block is looked at. */
const WORD_ALONE = /^[^\p{L}\p{N}]*(same|drop)[^\p{L}\p{N}]*$/iu;
const WORD_CHARS = 40;

type Verdict = 'same' | 'drop' | 'new';
type Head =
  { at: number; verdict?: Verdict } | { add: string } | { part: string } | { nothing: true } | { unknown: true };

/** The line as a header would stand in it, without what is put around one. */
function bare(line: string): string {
  const s = line.replace(BEFORE_HEADER, '');
  let end = s.length;
  while (end > 0 && AFTER_HEADER.includes(s[end - 1])) end--;
  return s.slice(0, end);
}

/** A block without a code fence at its end that closes none of its own: it closes one the reply was wrapped in. */
function withoutStrayFence(lines: string[]): string[] {
  let fences = 0;
  let last = -1;
  for (const [i, line] of lines.entries()) {
    const said = line.trim();
    if (FENCE.test(said)) fences++;
    if (said !== '') last = i;
  }
  return fences % 2 === 1 && BARE_FENCE.test(lines[last].trim()) ? lines.slice(0, last) : lines;
}

export function readRefreshReply(reply: string, asked: ReadonlySet<number>, cutShort: boolean): RefreshReply {
  const blocks: Array<{ head: Head; lines: string[] }> = [];
  // The code marks of the block so far: an odd number leaves a code block open.
  let fences = 0;
  for (const line of reply.split('\n')) {
    const m = HEADER.exec(bare(line));
    // An indented line, or one of a code block, is the paragraph's own: the output of a test run begins so.
    if (!m && !(line.startsWith('===') && fences % 2 === 0)) {
      if (FENCE.test(line.trim())) fences++;
      blocks[blocks.length - 1]?.lines.push(line);
      continue;
    }
    fences = 0;
    if (blocks.length === MAX_BLOCKS) break;
    const head: Head = !m
      ? { unknown: true }
      : m[1] !== undefined
        ? { at: Number(m[1]), verdict: m[2]?.toLowerCase() as Verdict | undefined }
        : m[3] !== undefined
          ? { add: m[3].trim().slice(0, TITLE_CHARS) }
          : m[4] !== undefined
            ? { part: m[4].trim().slice(0, TITLE_CHARS) }
            : { nothing: true };
    blocks.push({ head, lines: [] });
  }
  if (cutShort) blocks.pop();

  const out: RefreshReply = { answers: new Map(), additions: [], parts: [], nothing: false };
  for (const { head, lines: given } of blocks) {
    const lines = withoutStrayFence(given);
    const text = lines.join('\n').trim();
    if ('unknown' in head) continue;
    if ('nothing' in head) out.nothing = true;
    else if ('at' in head) {
      if (!asked.has(head.at) || out.answers.has(head.at)) continue;
      // What stands under "same" or "drop" is not read. A number alone counts when only the word stands under it, and
      // "new" with only the word under it brings no paragraph: any other remark would take the place of right text.
      const word = text.length <= WORD_CHARS ? WORD_ALONE.exec(text)?.[1].toLowerCase() : undefined;
      const verdict = head.verdict ?? word;
      if (verdict === 'same' || verdict === 'drop') out.answers.set(head.at, { kind: verdict as 'same' | 'drop' });
      else if (verdict === 'new' && word === undefined && text !== '') out.answers.set(head.at, { kind: 'new', text });
    } else if ('add' in head) {
      if (text !== '' && out.additions.length < MAX_NEW) out.additions.push({ part: head.add, text });
    } else {
      // The entry's lines first, then the paragraphs.
      let from = 0;
      while (from < lines.length && (lines[from].trim() === '' || FIELD.test(lines[from].trim()))) from++;
      const fields = lines.slice(0, from).join('\n').trim();
      const body = lines.slice(from).join('\n').trim();
      if (titleKey(head.part) !== '' && fields !== '' && body !== '' && out.parts.length < MAX_NEW)
        out.parts.push({ title: head.part, fields, text: body });
    }
  }
  return out;
}
