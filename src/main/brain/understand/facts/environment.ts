import { joinedOnce, type Missed, type Row, type Source, row } from './source';
import { literal } from './values';

// Settings read from the environment, with what is used when they are missing.

export const CODE_SUFFIXES = new Set(
  '.go .py .ts .tsx .js .jsx .mjs .swift .kt .kts .java .cs .rb .php .rs .ex .exs .ps1 .sh .bash .cpp .cc .h'.split(
    ' ',
  ),
);

const READS = [
  /(?:os\.)?(?:environ\.get|getenv|Getenv|LookupEnv|get_env|GetEnvironmentVariable|ENV\.fetch)\(\s*["']([A-Z][A-Z0-9_]{2,})["'](?:\s*,\s*([^)\n]{1,80}))?\)/g,
  /process\.env(?:\.([A-Z][A-Z0-9_]{2,})|\[["']([A-Z][A-Z0-9_]{2,})["']\])(?:\s*(?:\?\?|\|\|)\s*([^;,)\n}]{1,60}))?/g,
  /(?:environ|environment|ENV)\[\s*["']([A-Z][A-Z0-9_]{2,})["']\s*\]/g,
  /env::var\(\s*"([A-Z][A-Z0-9_]{2,})"/g,
  /\$env:([A-Z][A-Z0-9_]{2,})/g,
  // What may stand before the name is bounded: a file of many such calls with no name must not be walked through again and again.
  /(?:mustMapEnv|requireEnv|get_env_or_fail|EnvironmentConfig)\w{0,100}\([^"')]{0,500}["']([A-Z][A-Z0-9_]{2,})["']/g,
];
const NAME = /^[A-Z][A-Z0-9_]{2,}$/;
const ENV_FILE = /^(?:\.env(\.\w+)?|[\w.-]*\.env)$/;

interface Read {
  rel: string;
  line: number;
  fallback: string | null;
  hasFallback: boolean;
}
interface Given {
  rel: string;
  line: number;
  value: string;
}

const readsAt = (file: Source): boolean =>
  CODE_SUFFIXES.has(file.suffix) ||
  /^(Dockerfile|docker-compose|compose)/.test(file.base) ||
  ['.yml', '.yaml', '.mk'].includes(file.suffix) ||
  file.base === 'Makefile';

/** What one file gives when the setting is not set: a fallback it has anywhere stands for its reads without one. */
function whenUnset(uses: readonly Read[]): string[] {
  const written = joinedOnce(uses.flatMap((u) => (u.fallback ? [u.fallback] : [])));
  if (written.length) return written;
  return [uses.some((u) => u.hasFallback) ? 'a value worked out in the code' : 'no fallback'];
}

/** A value without the quotes it may stand in: `"8080"` and `8080` are one. */
const bare = (value: string): string => value.replace(/^"([\s\S]*)"$/, '$1');

/** What holds when a setting is missing and where it is read; each file with its own where the files do not agree. */
function unset(uses: readonly Read[], set: string): string {
  const files = new Map<string, Read[]>();
  for (const u of uses) {
    const of = files.get(u.rel);
    if (of) of.push(u);
    else files.set(u.rel, [u]);
  }
  const each = [...files].flatMap(([rel, of]) => whenUnset(of).map((value) => ({ rel, value })));
  if (new Set(each.map((e) => bare(e.value))).size > 1) {
    const listed = each.map((e) => `${e.rel}: ${e.value}`).join(', ');
    return `when it is not set the files differ (${listed.slice(0, 300)})${set}`;
  }
  const first = uses.find((u) => u.fallback) ?? uses.find((u) => u.hasFallback) ?? uses[0];
  const state = first.fallback
    ? `${first.fallback} when it is not set`
    : first.hasFallback
      ? 'falls back to a value worked out in the code'
      : 'no fallback in the code';
  const where = joinedOnce(uses.map((u) => u.rel))
    .join(', ')
    .slice(0, 200);
  return `${state}${set}; read in ${where}`;
}

/** The files each of the names stands in as a word of its own, in one walk over the files. */
function filesNaming(names: ReadonlySet<string>, files: readonly Source[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (names.size === 0) return out;
  for (const file of files)
    for (const [word] of file.text.matchAll(/\w+/g)) {
      if (!names.has(word)) continue;
      const list = out.get(word) ?? [];
      if (list[list.length - 1] !== file.rel) list.push(file.rel);
      out.set(word, list);
    }
  return out;
}

/** `files` are all the files; names are read from the product files, and looked for in every one. */
export function environment(files: readonly Source[], missed: Missed): Row[] {
  // A file left out, or a cut line, may hold a use of any name.
  const unseen = missed.has('environment') || files.some((f) => f.cut);
  const reads = new Map<string, Read[]>();
  const given = new Map<string, Given[]>();
  for (const file of files) {
    if (!file.product) continue;
    if (readsAt(file))
      for (const pattern of READS)
        for (const m of file.text.matchAll(pattern)) {
          const found = m.slice(1).filter(Boolean);
          const name = found.find((x) => NAME.test(x));
          if (!name) continue;
          const last = found[found.length - 1];
          const list = reads.get(name) ?? [];
          list.push({
            rel: file.rel,
            line: file.lineAt(m.index),
            fallback: last === name ? null : literal(last),
            hasFallback: last !== name,
          });
          reads.set(name, list);
        }
    if (ENV_FILE.test(file.base))
      file.lines.forEach((line, i) => {
        const m = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]{2,})=(.*)$/.exec(line);
        if (!m) return;
        const list = given.get(m[1]) ?? [];
        list.push({ rel: file.rel, line: i + 1, value: m[2].trim() });
        given.set(m[1], list);
      });
  }
  const rows: Row[] = [];
  for (const [name, uses] of reads) {
    const set = given.get(name)?.[0];
    const to = set ? `; ${set.rel} sets it to ${set.value || 'nothing'}` : '';
    rows.push(
      row({
        kind: 'environment',
        name,
        text: `Environment setting ${name}: ${unset(uses, to)}`,
        rel: uses[0].rel,
        line: uses[0].line,
      }),
    );
  }
  const unread = [...given].filter(([name]) => !reads.has(name));
  const users = filesNaming(new Set(unread.map(([name]) => name)), files);
  for (const [name, [first]] of unread) {
    const used = (users.get(name) ?? [])
      .filter((rel) => rel !== first.rel)
      .join(', ')
      .slice(0, 200);
    if (!used && unseen) missed.add('environment');
    const uses = used ? `; used in ${used}` : unseen ? '' : '; no other file of the project uses the name';
    rows.push(
      row({
        kind: 'environment',
        name,
        text: `Environment setting ${name}: ${first.rel} sets it to ${first.value || 'nothing'}${uses}`,
        rel: first.rel,
        line: first.line,
      }),
    );
  }
  return rows;
}
