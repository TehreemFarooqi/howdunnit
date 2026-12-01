import type { Reference } from '../../shared/types';

/** One line of the list under an answer. `text` is always one tidy line of plain text; `path` is set only for a file that can be shown in its folder. */
export interface SourceLine {
  kind: 'file';
  key: string;
  text: string;
  /** The project-relative path exactly as the app supplied it, for the reveal call. Null when there is nothing to reveal. */
  path: string | null;
}

const MAX_LINE = 200;
// Control characters (C0 and C1), bidirectional overrides and isolates, direction marks, zero-width characters, word joiner and
// invisible operators, the combining grapheme joiner, the soft hyphen and the tag characters (astral, so the `u` flag).
// prettier-ignore
// eslint-disable-next-line no-control-regex, no-misleading-character-class -- the combining character is listed to be removed
const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u034f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/gu;

/** Hidden characters are dropped, any run of white space (line breaks included) becomes one space, and a text longer than `max` is cut with an ellipsis, never inside a surrogate pair. */
function tidy(text: string, max = MAX_LINE): string {
  const one = text.toWellFormed().replace(HIDDEN, '').replace(/\s+/g, ' ').trim();
  if (one.length <= max) return one;
  let end = max - 1;
  const last = one.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1; // the first half of a pair stays with its second half
  return `${one.slice(0, end)}…`;
}

/** Identifies one list of sources (what it shows and the project it reveals in), so state that belongs to a list is not carried to the next. */
export function sourcesKey(lines: SourceLine[], projectId: string | null): string {
  return `${projectId ?? ''}\u0000${lines.map((l) => l.key).join('\u0000')}`;
}

/** The reveal error raised on the list with this key, or null when it was raised on another one. */
export function shownError(raised: { key: string; message: string } | null, key: string): string | null {
  return raised !== null && raised.key === key ? raised.message : null;
}

/**
 * The plain list of sources under an answer: the code files the answer rests on, each once by path (line ranges are dropped), in
 * the order first cited. A cited code block gives its file; a cited page of the notes gives the code files it was written from; a
 * cited decision record gives the code files it is tied to. Pages and history are not listed themselves: the reader is pointed at the code. A path whose text is empty once cleaned is left out.
 * Everything here is untrusted text and stays text.
 */
export function sourceLines(references: Reference[], canReveal: boolean): SourceLine[] {
  const files = new Map<string, SourceLine>();
  const add = (path: string): void => {
    const text = tidy(path);
    if (text === '' || files.has(path)) return;
    files.set(path, { kind: 'file', key: `file:${path}`, text, path: canReveal ? path : null });
  };
  for (const r of references) {
    if (r.kind === 'code') add(r.path);
    else if (r.kind === 'note' || r.kind === 'history') for (const f of r.files ?? []) add(f);
  }
  return [...files.values()];
}
