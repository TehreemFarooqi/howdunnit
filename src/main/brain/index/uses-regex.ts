import { MAX_USES } from './lang/uses';
import type { RawUse, SymbolRow } from './store';

const TOKEN = /[A-Za-z_][A-Za-z0-9_]*/g;
const MIN_TOKEN = 3;
const MAX_TOKENS_PER_FUNCTION = 300;
const MAX_FUNCTION_LINES = 400;
const STRING = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g;
/** A line longer than this (minified or generated code, or a crafted file) is not read: no name on it is worth the time. */
const MAX_LINE_CHARS = 4000;
/** How far back from a name the qualifier and the declaring keyword are looked for, and how far ahead its call shape. */
const LOOK_BACK = 64;
const LOOK_AHEAD = 80;
const LINE_COMMENT = /^\s*(?:\/\/|#|--|;|\*(?!\w)|\/\*)/;
/** What follows a name that is called: its arguments, or a trailing closure (`work { .. }`), with optional type arguments. */
const CALL_SHAPE = /^(?:<[^<>()]*>)?\s*[({]/;
/** What follows a type's name when the type is used by name: `Type.self`, `Type.shared`. */
const TYPE_MEMBER = /^\.[A-Za-z_]\w*(?![\w(<])/;
/** A keyword before a name means the name is being declared there, not used. */
const DECLARES =
  /(?:\b(?:func|fun|def|fn|function|sub|proc|init|class|struct|enum|protocol|extension|actor|interface|object|trait|typealias|var|let|val|const|case)\s+)$/;
/** The path before a `.` that comes right before a name: `a.b` in `a.b.name(`. Space after a name is matched in one place only, so a chain the pattern cannot match is given up in linear time. */
const QUALIFIER = /((?:[A-Za-z_]\w*\s*(?:[?!]\s*)?\.\s*)*[A-Za-z_]\w*)\s*(?:[?!]\s*)?\.\s*$/;
/** A line that starts a type or an extension; it ends the function above it when it is not indented deeper. */
const TYPE_HEADER =
  /^\s*(?:(?:public|private|internal|fileprivate|open|final|abstract|sealed|data|static|@\w+(?:\([^)]*\))?)\s+)*(?:extension|class|struct|enum|protocol|actor|interface|object|trait|impl)\b/;

/** A parameter on a signature line (`work: () -> Void`, `_ done: Bool`, `with run: Int`): its inner name. */
const PARAMETER = /[(,]\s*(?:\w+\s+)?([A-Za-z_]\w*)\s*:/g;
/** A local declared in the body (`let process = ..`). */
const LOCAL = /\b(?:let|var|val)\s+([A-Za-z_]\w*)/g;

const indentOf = (l: string): number => l.length - l.trimStart().length;

/**
 * For a file read with the line patterns (no syntax tree): the names that are called in each function's lines, outside
 * comments. A call is a name followed by `(` or by a trailing closure `{`, so a label, a property or a local that shares a
 * name with a function is not one; a capitalized name with a member after it (`Type.self`, `Type.shared`) is a type used by name. A call on an object (`x.name(`) carries its receiver. Which names are the project's own
 * functions and types is not known here; the resolution against the index keeps those and drops the rest. Every hit is flagged as a token scan: a call-shaped name is a call, a type used by name a value. A function runs from its line to the line before the next symbol, the closing brace
 * at its own indent, or the next type or extension header, so a following declaration's names are never counted in it.
 */
export function regexUses(text: string, symbols: readonly SymbolRow[]): RawUse[] {
  const lines = text.split(/\r?\n/);
  const sorted = [...symbols].sort((a, b) => a.startLine - b.startLine);
  const out: RawUse[] = [];
  const commentLine = commentMask(lines);
  for (let i = 0; i < sorted.length && out.length < MAX_USES; i++) {
    const f = sorted[i];
    if (f.kind !== 'function' && f.kind !== 'method') continue;
    let j = i + 1;
    while (j < sorted.length && sorted[j].startLine <= f.startLine) j++;
    const next = sorted[j];
    const last = Math.min(lines.length, next ? next.startLine - 1 : lines.length, f.startLine + MAX_FUNCTION_LINES);
    const indent = indentOf(lines[f.startLine - 1] ?? '');
    const seen = new Set<string>();
    // A bare call of a name the function itself holds (a closure parameter or a local) is not a call of a project function.
    const held = new Set<string>();
    const signature = lines[f.startLine - 1] ?? '';
    if (signature.length <= MAX_LINE_CHARS)
      for (const m of signature.slice(Math.max(0, signature.indexOf('('))).matchAll(PARAMETER)) held.add(m[1]);
    let examined = 0; // every name looked at counts, so a function of endless repeats stops too
    // The signature line counts: a one-line function has nothing else.
    for (let ln = f.startLine; ln <= Math.max(last, f.startLine) && examined <= MAX_TOKENS_PER_FUNCTION; ln++) {
      const raw = lines[ln - 1];
      if (raw.length > MAX_LINE_CHARS) continue;
      if (ln > f.startLine && raw.trim() !== '') {
        if (TYPE_HEADER.test(raw) && indentOf(raw) <= indent) break;
        if (raw.trimStart().startsWith('}') && indentOf(raw) <= indent) break;
      }
      if (commentLine[ln - 1]) continue;
      const code = raw.replace(STRING, '""').replace(/(^|[^:])\/\/.*$/, '$1');
      for (const m of code.matchAll(LOCAL)) held.add(m[1]);
      for (const m of code.matchAll(TOKEN)) {
        const name = m[0];
        if (name.length < MIN_TOKEN) continue;
        if (++examined > MAX_TOKENS_PER_FUNCTION) break;
        const at = m.index ?? 0;
        const after = code.slice(at + name.length, at + name.length + LOOK_AHEAD);
        const byName = /^[A-Z]/.test(name) && TYPE_MEMBER.test(after);
        const called = CALL_SHAPE.test(after);
        if (!(called || byName)) continue;
        const before = code.slice(Math.max(0, at - LOOK_BACK), at);
        if (DECLARES.test(before)) continue;
        let qualifier = '';
        if (/\.\s*$/.test(before)) qualifier = QUALIFIER.exec(before)?.[1].replace(/[\s?!]/g, '') ?? '?';
        else if (held.has(name)) continue;
        const key = `${qualifier}|${name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          callerName: f.name,
          callerLine: f.startLine,
          name,
          qualifier,
          kind: called ? 'call' : 'value',
          line: ln,
          scan: true,
        });
      }
    }
  }
  return out;
}

/** Which lines are wholly comment: a line comment, or inside a block comment. */
function commentMask(lines: readonly string[]): boolean[] {
  const mask: boolean[] = [];
  let inBlock = false;
  for (const l of lines) {
    if (inBlock) {
      mask.push(true);
      if (l.includes('*/')) inBlock = false;
      continue;
    }
    if (LINE_COMMENT.test(l)) {
      mask.push(true);
      if (/^\s*\/\*/.test(l) && !l.includes('*/')) inBlock = true;
      continue;
    }
    mask.push(false);
  }
  return mask;
}
