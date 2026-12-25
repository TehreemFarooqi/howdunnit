import { one, type Row, type Source, row } from './source';
import { argsAt, literal, quoted } from './values';

// Command-line flags and options, with what holds when nobody gives them.

const GO_FLAG =
  /\b\w+\.(String|Bool|Int|Int32|Int64|Uint|Float64|Duration|StringSlice|StringArray|StringToString|Text|Func)(Var)?(P)?\(/g;
const PY_OPTION = /\badd_argument\(|@\w*\.?option\(/g;

/** The one value each field name is given in the Go files, for a flag whose default is read from such a field. */
function givenToFields(files: readonly Source[]): (expression: string) => string | null {
  const made = new Map<string, Set<string>>();
  for (const file of files) {
    if (!file.rel.endsWith('.go')) continue;
    file.lines.forEach((line, i) => {
      // Set in, or after an empty line.
      if (!/^\s/.test(line) && !(i > 0 && file.lines[i - 1].trim() === '')) return;
      const m = /^\s*([A-Z]\w+):(.*)$/.exec(line);
      if (!m) return;
      let rest = m[2].trim();
      for (let k = i + 1; rest === '' && k < file.lines.length; k++) rest = file.lines[k].trim();
      if (rest.length < 2 || !rest.endsWith(',')) return;
      const values = made.get(m[1]) ?? new Set<string>();
      values.add(literal(rest.slice(0, -1)) ?? '?');
      made.set(m[1], values);
    });
  }
  return (expression) => {
    const m = /^\w+(?:\.\w+)*\.([A-Z]\w+)(?:\.String\(\))?$/.exec(expression);
    const values = m && made.get(m[1]);
    if (!values || values.size !== 1 || values.has('?')) return null;
    return [...values][0];
  };
}

function goFlags(file: Source, known: (expression: string) => string | null, rows: Row[]): void {
  for (const m of file.text.matchAll(GO_FLAG)) {
    const { args } = argsAt(file.text, m.index + m[0].length - 1);
    if (!args) continue;
    const k = m[2] ? args.slice(1) : args;
    if (k.length < 3) continue;
    const name = quoted(k[0])?.body;
    const use = quoted(k[k.length - 1])?.body;
    if (name === undefined || use === undefined || !/^[a-z][\w.-]+$/.test(name)) continue;
    const written = k[m[3] ? 2 : 1];
    const plain = literal(written);
    const value = plain && !/^[a-z]\w*\.[A-Z]\w+$/.test(written.trim()) ? plain : known(written.trim());
    const state =
      value && value !== '""'
        ? `default ${value}`
        : value === '""'
          ? 'no default (empty)'
          : `default comes from ${one(written, 60)}`;
    const said = one(use, 260);
    rows.push(
      row({
        kind: 'flag',
        name: `--${name}`,
        text: `Command-line flag --${name}: ${state}${said ? `. ${said}` : ''}`,
        rel: file.rel,
        line: file.lineAt(m.index),
      }),
    );
  }
}

function pythonOptions(file: Source, rows: Row[]): void {
  for (const m of file.text.matchAll(PY_OPTION)) {
    const { args } = argsAt(file.text, m.index + m[0].length - 1);
    if (!args) continue;
    const name = args.map((a) => quoted(a)?.body).find((b) => b?.startsWith('--'));
    if (!name) continue;
    const named = new Map<string, string>();
    for (const a of args) {
      // eslint-disable-next-line regexp/no-super-linear-backtracking -- Tried on one argument of a call, of at most 4,000 characters: under 1 ms.
      const pair = /^(\w+)\s*=\s*([\s\S]*)$/.exec(a);
      if (pair) named.set(pair[1], pair[2]);
    }
    const given = named.get('default');
    const value = given === undefined ? null : literal(given);
    const help = quoted((named.get('help') ?? '').trim())?.body;
    const state =
      named.get('required')?.trim() === 'True'
        ? 'must be given'
        : value
          ? `default ${value}`
          : (named.get('action') ?? '').includes('store_true') || named.get('is_flag') === 'True'
            ? 'off unless given'
            : given !== undefined
              ? `default comes from ${one(given, 50)}`
              : 'nothing when left out';
    rows.push(
      row({
        kind: 'flag',
        name,
        text: `Command-line option ${name}: ${state}${help === undefined ? '' : `. ${one(help, 240)}`}`,
        rel: file.rel,
        line: file.lineAt(m.index),
      }),
    );
  }
}

export function flags(files: readonly Source[]): Row[] {
  const rows: Row[] = [];
  const known = givenToFields(files);
  for (const file of files) {
    if (file.suffix === '.go') goFlags(file, known, rows);
    if (file.suffix === '.py') pythonOptions(file, rows);
  }
  return rows;
}
