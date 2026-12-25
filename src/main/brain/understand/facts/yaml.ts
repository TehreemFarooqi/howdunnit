import { Composer, isAlias, isMap, isPair, isScalar, Parser, type Document, type Pair } from 'yaml';

// YAML as the facts need it: the `yaml` library reads it (YAML 1.2, with merge keys), and what one file may cost is
// bounded here. A file that cannot be read gives no facts.

/** A number of a YAML file, shown as the file writes it (`1.30`). */
export class Decimal {
  constructor(
    readonly value: number,
    readonly written: string,
  ) {}
}

export type YamlValue = null | boolean | number | string | Decimal | YamlValue[] | YamlMap;
export type YamlMap = Map<YamlValue, YamlValue>;

/**
 * The longest file read. At this length the slowest text made for it takes the library about 100 ms; a longer one holds
 * the main process for longer, and is left out as not read.
 */
export const MAX_YAML_CHARS = 40_000;
const MAX_DEPTH = 60;
/** That many brackets opened one inside the other are refused before the library walks down them. */
const TOO_DEEP = /(?:[[{]\s*){61}/;
/**
 * What a file may unfold to, counted in values and characters, a list or map with its two brackets. A name (`*name`)
 * shares its value here, but every reader walks or writes it out at its full size. A real file needs a few thousand.
 */
const MAX_UNFOLDED = 200_000;
/** A key that stands twice is taken as its last, and a merge key (`<<`) is followed. */
const OPTIONS = { merge: true, uniqueKeys: false, prettyErrors: false, logLevel: 'error' } as const;

/** The documents of a text, ended at the first error: the library would otherwise go on and note every later one. */
function documentsOf(text: string): Document[] {
  const composer = new Composer(OPTIONS);
  // The library's own, and private in its types: it is where each error is handed over.
  const inner = composer as unknown as { onError(at: unknown, code: string, why: string, warning?: boolean): void };
  inner.onError = (_at, code, _why, warning) => {
    if (!warning) throw new SyntaxError(code);
  };
  const documents = Array.from(composer.compose(new Parser().parse(text), false, text.length));
  if (documents.some((d) => d.errors.length > 0)) throw new SyntaxError('not YAML');
  return documents;
}

class TooLarge extends Error {}

/** What a name stands for; no value while it is being made. */
type Named = { value?: YamlValue; size: number };

/**
 * The values of one document, counted as they are made: a name costs the whole size of what it stands for, so a merge
 * of it is paid before anything is copied. The library's own `toJS` follows names with no such count.
 */
function valueOf(document: Document, spent: { size: number }): YamlValue {
  const names = new Map<string, Named>();
  const charge = (size: number): void => {
    if ((spent.size += size) > MAX_UNFOLDED) throw new TooLarge();
  };
  const make = (node: unknown, depth: number): YamlValue => {
    if (isAlias(node)) {
      const named = names.get(node.source);
      // A name that is not there, or a list or map that holds itself.
      if (named?.value === undefined) throw new SyntaxError('no such value');
      charge(named.size);
      return named.value;
    }
    if (node === null) return null;
    const anchor = (node as { anchor?: string }).anchor;
    const named: Named = { size: spent.size };
    if (anchor) names.set(anchor, named);
    let value: YamlValue;
    if (isScalar(node)) {
      const read = node.value;
      if (typeof read === 'number') value = new Decimal(read, node.source ?? `${read}`);
      else if (read === null || typeof read === 'boolean' || typeof read === 'string') value = read;
      else value = node.source ?? null;
      charge(typeof value === 'string' ? value.length + 1 : 1);
    } else {
      if (depth > MAX_DEPTH) throw new SyntaxError('too deep');
      charge(3);
      if (isMap(node) || isPair(node)) value = mapOf(isPair(node) ? [node] : node.items, depth + 1);
      else value = (node as { items: unknown[] }).items.map((item) => make(item, depth + 1));
    }
    named.value = value;
    named.size = spent.size - named.size;
    return value;
  };
  const mapOf = (pairs: readonly Pair[], depth: number): YamlMap => {
    const map: YamlMap = new Map();
    for (const { key, value } of pairs) {
      // The library's mark for a merge key: a key written in the map itself is kept over what is merged.
      if (isScalar(key) && typeof key.value === 'symbol') {
        const merged = make(value, depth);
        for (const from of Array.isArray(merged) ? merged : [merged]) {
          if (!(from instanceof Map)) throw new SyntaxError('a merge of what is no map');
          for (const [k, v] of from) if (!map.has(k)) map.set(k, v);
        }
        continue;
      }
      const word = make(key, depth);
      if (word instanceof Map || Array.isArray(word)) throw new SyntaxError('a key that is not a word');
      map.set(word, make(value, depth));
    }
    return map;
  };
  return make(document.contents, 0);
}

/** The documents of a YAML file, or null when it cannot be read. `tooLarge` is called when it is too much to read. */
export function readYaml(text: string, tooLarge?: () => void): YamlValue[] | null {
  if (text.length > MAX_YAML_CHARS) {
    tooLarge?.();
    return null;
  }
  if (TOO_DEEP.test(text)) return null;
  try {
    const spent = { size: 0 };
    return documentsOf(text)
      .filter((d) => d.contents !== null)
      .map((d) => valueOf(d, spent));
  } catch (err) {
    if (err instanceof TooLarge) tooLarge?.();
    return null;
  }
}

/** Whether a value counts as there, as the lists were measured: nothing, false, zero, '' and empty lists do not. */
export function filled(value: YamlValue | undefined): boolean {
  if (value === undefined || value === null || value === false || value === 0 || value === '') return false;
  if (value instanceof Decimal) return value.value !== 0;
  if (Array.isArray(value)) return value.length > 0;
  return !(value instanceof Map) || value.size > 0;
}

const WRITTEN_CHARS = 2000;

/** A value as the lists write it: True, None, 1.3, ['a', 'b']. */
export function written(value: YamlValue | undefined, inside = false, depth = 0): string {
  if (value === undefined || value === null) return 'None';
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return inside ? `'${value}'` : value;
  if (value instanceof Decimal) return value.written;
  if (depth > 3) return '...';
  let out = '';
  for (const [key, item] of value instanceof Map ? value : value.entries()) {
    if (out.length > WRITTEN_CHARS) break;
    const shown = written(item, true, depth + 1);
    out += `${out ? ', ' : ''}${value instanceof Map ? `${written(key as YamlValue, true, depth + 1)}: ` : ''}${shown}`;
  }
  return value instanceof Map ? `{${out}}` : `[${out}]`;
}
