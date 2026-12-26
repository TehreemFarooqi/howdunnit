import { row, suffixOf, type Missed, type Row, type Source } from './source';
import { literal } from './values';

// Names a project declares and no line of the files read holds again. Said only of a name the language itself closes to
// the outside: what a framework, an engine or a user of a library can reach is not known from the project's files. Nor is
// it said where a code file the index left out could use the name. Methods are left out, because they may be called through
// an interface; so are main, init, and anything a comment or a decorator asks the compiler or a framework to use.

const WORD = /[A-Za-z_][A-Za-z0-9_]*/g;

const FUNCTIONS: Record<string, RegExp> = {
  '.go': /^func (\w+)[[(]/,
  '.py': /^(?:async )?def (\w+)\(/,
  '.swift': /^\s*(?:(?:private|fileprivate|internal|static) )+func (\w+)[<(]/,
  '.kt': /^\s*(?:(?:private|internal) )+(?:suspend |inline )*fun (?:<[^>]+> )?(\w+)\(/,
  '.ts': /^(?:async )?function (\w+)[<(]|^const (\w+) = (?:async )?\([^)]*\)[^=]*=>/,
  '.tsx': /^(?:async )?function (\w+)[<(]/,
  '.js': /^(?:async )?function (\w+)\(/,
  '.java': /^\s*private (?:static )?(?:final )?[\w<>[\]]+ (\w+)\(/,
};

// eslint-disable-next-line regexp/no-super-linear-backtracking -- Tried on a line of at most 4,000 characters: under 20 ms at worst.
const SCRIPT_CONSTANT = /^\s*(?:export )?const\s+([A-Z][A-Z0-9_]{2,})\s*(?::[^=]+)?=\s*(.+)$/;
// eslint-disable-next-line regexp/no-super-linear-backtracking -- Tried on a line of at most 4,000 characters: under 20 ms at worst.
const TYPED_CONSTANT = /^\s*(?:public |private |internal |static |final )*const\s+\w+\s+(\w{3,})\s*=\s*(.+)$/;
const CONSTANTS: Record<string, RegExp> = {
  // eslint-disable-next-line regexp/no-super-linear-backtracking -- Tried on a line of at most 4,000 characters: under 20 ms at worst.
  '.go': /^\s*(?:const\s+|var\s+)?([A-Za-z_]\w{2,})(?:\s+[\w.[\]]+)?\s*=\s*(.+)$/,
  // eslint-disable-next-line regexp/no-super-linear-backtracking -- Tried on a line of at most 4,000 characters: under 20 ms at worst.
  '.py': /^([A-Z][A-Z0-9_]{2,})\s*(?::[^=]+)?=\s*(.+)$|^\s{4}([a-z_]\w+)\s*:\s*[\w[\],|."'][\w[\], |."']*=\s*(.+)$/,
  '.swift':
    // eslint-disable-next-line regexp/no-super-linear-backtracking -- Tried on a line of at most 4,000 characters: under 20 ms at worst.
    /^\s*(?:public |internal |private |fileprivate |open )*(?:static )?(?:let|var)\s+(\w{3,})\s*(?::[ \t]*[\w.<>[\]?][\w.<>[\]? ]*)?=\s*(.+)$/,
  '.kt':
    // eslint-disable-next-line regexp/no-super-linear-backtracking -- Tried on a line of at most 4,000 characters: under 20 ms at worst.
    /^\s*(?:public |internal |private |override )*(?:const )?va[lr]\s+(\w{3,})\s*(?::\s*[\w.<>?]+\s*)?=\s*(.+?),?$/,
  '.ts': SCRIPT_CONSTANT,
  '.tsx': SCRIPT_CONSTANT,
  '.js': SCRIPT_CONSTANT,
  '.jsx': SCRIPT_CONSTANT,
  '.mjs': SCRIPT_CONSTANT,
  '.cs': TYPED_CONSTANT,
  '.java': TYPED_CONSTANT,
  '.php': TYPED_CONSTANT,
};
/** Private methods of Java that serialisation calls. */
const SERIALISED = new Set(['readObject', 'writeObject', 'readObjectNoData', 'readResolve', 'writeReplace']);

const NO_VALUE = new Set(['nil', 'null', 'None', '[]', '{}', '()', '""']);

/** The line up to a comment that follows the value. */
function beforeComment(value: string): string {
  const at = /\s(?:\/\/|#)\s/.exec(value)?.index;
  const code = (at === undefined ? value : value.slice(0, at)).trim();
  let end = code.length;
  while (end > 0 && code[end - 1] === ',') end--;
  return code.slice(0, end);
}

interface Declared {
  name: string;
  what: 'function' | 'constant';
  file: Source;
  line: number;
}

/** Names given a value that stands in the code as it is. */
function constants(file: Source): Declared[] {
  const pattern = CONSTANTS[file.suffix];
  if (!pattern) return [];
  const out: Declared[] = [];
  let inGroup = false;
  file.lines.forEach((line, i) => {
    if (file.suffix === '.go') {
      if (/^(const|var)\s*\(/.test(line)) inGroup = true;
      else if (line.startsWith(')')) inGroup = false;
    }
    const m = pattern.exec(line);
    if (!m || (file.suffix === '.go' && !inGroup && !/^(const|var)\s/.test(line))) return;
    const [name, written] = m.slice(1).filter((x) => x !== undefined);
    const value = literal(beforeComment(written));
    if (value === null || NO_VALUE.has(value)) return;
    if (file.suffix === '.swift' || file.suffix === '.kt') {
      // Set in far: a local value. A private or changeable counter or flag is state, not a setting.
      if (line.length - line.trimStart().length > 8) return;
      if (/^(0|0\.0|true|false|"")$/.test(value) && (line.includes('private') || /^\s*var /.test(line))) return;
    }
    out.push({ name, what: 'constant', file, line: i + 1 });
  });
  return out;
}

function functions(file: Source): Declared[] {
  const pattern = FUNCTIONS[file.suffix];
  if (!pattern) return [];
  return file.lines.flatMap((line, i) => {
    const m = pattern.exec(line);
    const name = m?.slice(1).find(Boolean);
    if (!name || ['main', 'init', 'setup', 'teardown'].includes(name)) return [];
    if (file.lines.slice(Math.max(0, i - 3), i).some((u) => /^\s*(@|\/\/go:|\/\/export|#\[)/.test(u))) return [];
    return [{ name, what: 'function' as const, file, line: i + 1 }];
  });
}

const COUNTED =
  /\.(go|py|swift|kts?|java|[jt]sx?|cs|rb|php|rs|exs?|c|cpp|h|mm?|sh|ya?ml|toml|gradle|mk)$|Makefile$|Dockerfile/i;
const HASH_COMMENTS = /\.(py|rb|sh|ya?ml|toml|exs?|mk)$|Makefile$|Dockerfile/i;
/** The start of a block comment, past blanks. */
const OPENS = /\s*\/\*/y;

/** The words of a file without the lines that are only a comment: a name in the sentence above a function is no use of it. */
function count(file: Source, into: Map<string, number>): void {
  const hash = HASH_COMMENTS.test(file.rel);
  const comment = !COUNTED.test(file.rel) ? null : hash ? /^\s*#(?!!)/ : /^\s*\/\//;
  // A line that begins with `*` is a comment only inside a block; anywhere else it is code, such as `*out = limit`.
  let open = false;
  for (const line of file.lines) {
    // What follows the end of a block, or a whole comment, is code.
    let at = 0;
    if (open) {
      const end = line.indexOf('*/');
      if (end >= 0) [open, at] = [false, end + 2];
      else if (/^\s*\*/.test(line)) continue;
    }
    // Only a block that begins its line, or follows one that ended, is followed: `/*` further on may stand in a text.
    while (!open && comment && !hash) {
      OPENS.lastIndex = at;
      if (!OPENS.test(line)) break;
      const end = line.indexOf('*/', OPENS.lastIndex);
      if (end < 0) [open, at] = [true, line.length];
      else at = end + 2;
    }
    const code = line.slice(at);
    if (comment?.test(code)) continue;
    for (const word of code.match(WORD) ?? []) into.set(word, (into.get(word) ?? 0) + 1);
  }
}

/** How far a name can be used: its own file, the files of its folder, or those below a folder ('' for any file). */
type Reach = 'file' | 'folder' | { below: string };
const PROJECT: Reach = { below: '' };

/** A line that only a module has: what such a file does not export stays in it. */
const MODULE = /^\s*(?:import|export)\b[\s{*]|\brequire\(\s*['"]|^\s*(?:module\.)?exports\b/;

/** The files whose names see each other, by the suffix of one of them. */
const family = (suffix: string): string => (['.java', '.kt', '.kts'].includes(suffix) ? 'jvm' : suffix);

const folderOf = (rel: string): string => rel.slice(0, rel.lastIndexOf('/') + 1);

/**
 * How far the language lets the name declared on a line be used, or null when something outside the project's files may
 * use it. `holds` asks once for each file whether a line of it matches.
 */
function reachOf(
  file: Source,
  name: string,
  written: string,
  holds: (file: Source, pattern: RegExp) => boolean,
): Reach | null {
  // The words before the name; what only limits the setter says nothing about who reads.
  const head = written.replace(/\b\w+\(set\)/g, '').split(/[=(]/, 1)[0];
  switch (file.suffix) {
    case '.go':
      if (!/^[A-Z]/.test(name)) return 'folder';
      {
        // Only what lies below the folder that holds `internal` can import it, and the deepest one says the most.
        const at = `/${file.rel}`.lastIndexOf('/internal/');
        if (at >= 0) return { below: file.rel.slice(0, at) };
      }
      // A package under cmd/ can be imported by the commands beside it.
      return file.rel.startsWith('cmd/') ? PROJECT : null;
    case '.ts':
    case '.tsx':
    case '.js':
    case '.jsx':
    case '.mjs':
      if (/^\s*export\b/.test(written)) return null;
      return file.suffix === '.mjs' || holds(file, MODULE) ? 'file' : null;
    case '.swift':
      // What is internal a framework may call through a protocol of its own, so only what a file keeps to itself is closed.
      return /\b(?:private|fileprivate)\b/.test(head) ? 'file' : null;
    case '.kt':
    case '.kts':
      if (/\bprivate\b/.test(head)) return 'file';
      return /\binternal\b/.test(head) ? PROJECT : null;
    case '.cs':
      if (!/\bprivate\b/.test(head)) return null;
      // A class written over several files shares its private constants.
      return holds(file, /\bpartial\b/) ? PROJECT : 'file';
    case '.java':
      return /\bprivate\b/.test(head) && !SERIALISED.has(name) ? 'file' : null;
    case '.py':
      return name.startsWith('_') && !/^__\w+__$/.test(name) ? PROJECT : null;
    default:
      return null;
  }
}

/** Whether a name declared on this line is closed to the outside and to every code file the index left out. */
function closedNames(leftOut: readonly string[]): (file: Source, name: string, line: number) => boolean {
  const folders = new Set<string>();
  /** Every folder that a file left out lies in or below, so that no name walks through the files. */
  const above = new Set<string>();
  for (const rel of leftOut) {
    const of = family(suffixOf(rel.slice(rel.lastIndexOf('/') + 1)));
    folders.add(`${of}\0${folderOf(rel)}`);
    above.add(`${of}\0`);
    for (let at = rel.indexOf('/'); at >= 0; at = rel.indexOf('/', at + 1)) above.add(`${of}\0${rel.slice(0, at + 1)}`);
  }
  const held = new Map<RegExp['source'], Map<Source, boolean>>();
  const holds = (file: Source, pattern: RegExp): boolean => {
    let of = held.get(pattern.source);
    if (!of) held.set(pattern.source, (of = new Map()));
    let found = of.get(file);
    if (found === undefined) of.set(file, (found = file.lines.some((l) => pattern.test(l))));
    return found;
  };
  return (file, name, line) => {
    const reach = reachOf(file, name, file.lines[line - 1], holds);
    if (reach === null) return false;
    if (reach === 'file') return true;
    const of = family(file.suffix);
    return reach === 'folder' ? !folders.has(`${of}\0${folderOf(file.rel)}`) : !above.has(`${of}\0${reach.below}`);
  };
}

interface Field {
  name: string;
  file: Source;
  line: number;
  owner: string;
  tag: string;
}

const CONFIGURING = /config|setting|option/i;

/** Settings and stored values that could be filled in and never read. */
function candidates(file: Source): Field[] {
  const out: Field[] = [];
  const add = (name: string, i: number, owner: string, tag = ''): void =>
    void out.push({ name, file, line: i + 1, owner, tag });
  let owner: string | null = null;
  file.lines.forEach((line, i) => {
    if (file.suffix === '.go') {
      const struct = /^type (\w+) struct \{/.exec(line);
      if (struct) {
        owner = struct[1];
        return;
      }
      if (line.startsWith('}')) owner = null;
      const m = owner === null ? null : /^\t(\w+)\s+[\w[\]*.{}()]+(\s+`[^`]*`)?\s*(\/\/.*)?$/.exec(line);
      // A tagged field is filled from a file, and is looked at only in a type that configures something.
      if (m && !(m[2] && !CONFIGURING.test(file.rel + owner))) add(m[1], i, owner!, m[2] ?? '');
    } else if (file.suffix === '.py') {
      const type = /^class (\w+)/.exec(line);
      if (type) {
        owner = CONFIGURING.test(type[1] + file.rel) ? type[1] : null;
        return;
      }
      if (/^\S/.test(line)) owner = null;
      // eslint-disable-next-line regexp/no-super-linear-backtracking -- Tried on a line of at most 4,000 characters: under 20 ms at worst.
      const m = owner === null ? null : /^ {4}(\w+)\s*:\s*[^=]+(=.*)?$/.exec(line);
      if (m && !/^(def|return|if|for|#)/.test(line.trim())) add(m[1], i, owner!);
    } else if (file.suffix === '.swift') {
      // eslint-disable-next-line regexp/no-super-linear-backtracking -- Tried on a line of at most 4,000 characters: under 20 ms at worst.
      const type = /^\s*(?:public |internal |final )*(?:struct|class|enum|extension|actor) (\w+)(.*)$/.exec(line);
      if (type) owner = /Config|Setting|Option/.test(type[1]) && !type[2].includes(':') ? type[1] : null;
      const shared = owner === null ? null : /^\s+public (?:let|var) (\w+)\s*:/.exec(line);
      if (shared && !line.trimEnd().endsWith('{')) add(shared[1], i, owner!);
      const held = /^\s+(?:private |fileprivate |internal )(?:static )?(?:let|var) (\w+)\s*[:=]/.exec(line);
      if (held) add(held[1], i, '');
    }
  });
  return out;
}

/** Whether a word on a line is given a value there; anything else reads it. */
function sets(line: string, word: string, at: number, python: boolean): boolean {
  const after = line.slice(at + word.length);
  // self.x = x, where x is what was handed in.
  if (after.length < 3 && /^\s*;?$/.test(after)) {
    const head = line.slice(0, at).trimEnd();
    if (head.endsWith('=')) {
      const target = head.slice(0, -1).trimEnd();
      if (
        [`self.${word}`, `this.${word}`].some((t) => target.endsWith(t) && !/\w/.test(target.at(-t.length - 1) ?? ''))
      )
        return true;
    }
  }
  if ((!python && /^\s*:(?![:=])/.test(after)) || /^\s*=(?![=~>])/.test(after)) return true;
  if (!python) return false;
  if (/^\s*:/.test(after) && line.slice(0, at).trim() === '') return true;
  return /^"\s*:/.test(after) && line.slice(0, at).split('"').length % 2 === 0;
}

/**
 * A setting or stored value that is filled in and never read: in the product code its name stands only where it is
 * declared, given a value or written as the key of a value.
 */
function unreadFields(files: readonly Source[], closed: ReturnType<typeof closedNames>): Row[] {
  const found = files.filter((f) => f.product).flatMap(candidates);
  const declared = new Map<string, number>();
  for (const f of found) declared.set(f.name, (declared.get(f.name) ?? 0) + 1);
  const read = new Map<string, Array<{ file: Source; line: number }>>();
  const wanted = new Set([...declared.keys()].filter((n) => n.length > 3 && declared.get(n) === 1));
  for (const file of files) {
    if (!file.inUse) continue;
    const python = file.suffix === '.py';
    file.lines.forEach((line, i) => {
      if (/^\s*(\/\/|#)/.test(line)) return;
      for (const m of line.matchAll(WORD)) {
        if (!wanted.has(m[0])) continue;
        const list = read.get(m[0]) ?? [];
        // One that is not the declaration is enough.
        if (list.length >= 2 || sets(line, m[0], m.index, python)) continue;
        list.push({ file, line: i + 1 });
        read.set(m[0], list);
      }
    });
  }
  return found.flatMap(({ name, file, line, owner, tag }) => {
    if (!wanted.has(name) || !closed(file, name, line)) return [];
    if (read.get(name)?.some((u) => u.file !== file || u.line !== line)) return [];
    const stem = file.base.slice(0, file.base.length - file.suffix.length);
    // Tagged fields are handed on as a whole, and other fields may be held on purpose.
    if (tag || !CONFIGURING.test(`${stem} ${owner}`)) return [];
    const written = file.lines[line - 1];
    if (file.suffix === '.swift' && /\b(static )?let\b/.test(written) && /=\s*["\d]/.test(written)) return [];
    return [
      row({
        kind: 'unused' as const,
        what: 'setting' as const,
        name,
        text: `The setting ${name}${owner ? ` of ${owner}` : ''} is declared, and no line of the product files that were read reads it by its name.`,
        rel: file.rel,
        line,
      }),
    ];
  });
}

/** `leftOut` are the paths of the code files the index holds no text of. */
export function unused(files: readonly Source[], missed: Missed, leftOut: readonly string[] = []): Row[] {
  // What stands behind a cut, or in a file left out, is not known, so a name used there would read as used nowhere.
  if (missed.has('unused') || files.some((f) => f.inUse && f.cut)) {
    missed.add('unused');
    return [];
  }
  const inUse = new Map<string, number>();
  const tests = new Map<string, number>();
  for (const file of files) count(file, file.inUse ? inUse : tests);
  const closed = closedNames(leftOut);
  const product = files.filter((f) => f.product);
  const found = [...product.flatMap(functions), ...product.flatMap(constants)];
  const declared = new Map<string, number>();
  for (const d of found) declared.set(d.name, (declared.get(d.name) ?? 0) + 1);
  const rows: Row[] = [];
  for (const { name, what, file, line } of found) {
    // The one time it stands there is its own declaration.
    if (name.length < 4 || declared.get(name) !== 1 || inUse.get(name) !== 1) continue;
    // A class attribute of Python is read through the class.
    if (what === 'constant' && file.suffix === '.py' && /^\s/.test(file.lines[line - 1])) continue;
    if (!closed(file, name, line)) continue;
    rows.push(
      row({
        kind: 'unused',
        what,
        name,
        text: `The ${what} ${name} is declared here, and no other line of the product files that were read holds its name${tests.has(name) ? '; only tests and generated files do.' : '.'}`,
        rel: file.rel,
        line,
      }),
    );
  }
  return [...rows, ...unreadFields(files, closed)];
}
