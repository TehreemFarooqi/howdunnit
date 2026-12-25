import { lineIndex, one, type Row, type Source, row } from './source';

// Settings with their defaults and the commands people run by hand: Makefiles and npm scripts.

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Text or a number, or nothing: anything else is not a command or a version, and may be too deep to write out. */
const shown = (v: unknown): string | null => (typeof v === 'string' || typeof v === 'number' ? String(v) : null);

/** What stands between the quotes on a line. */
function quotedWords(line: string): string[] {
  const out: string[] = [];
  for (let i = line.indexOf('"'); i >= 0;) {
    let end = i + 1;
    while (end < line.length && line[end] !== '"') end += line[end] === '\\' ? 2 : 1;
    if (end >= line.length) break;
    out.push(line.slice(i + 1, end));
    i = line.indexOf('"', end + 1);
  }
  return out;
}

function makefile(file: Source, rows: Row[]): void {
  file.lines.forEach((line, i) => {
    const setting = /^([A-Z][A-Z0-9_]+)\s*\?=\s*(\S.*)$/.exec(line);
    if (setting)
      rows.push(
        row({
          kind: 'setting',
          text: `Makefile setting ${setting[1]}: default ${one(setting[2], 110)}`,
          rel: file.rel,
          line: i + 1,
        }),
      );
    // eslint-disable-next-line regexp/no-super-linear-backtracking -- Tried on a line of at most 4,000 characters: under 20 ms at worst.
    const command = /^([a-zA-Z][\w.-]*):(?!=)[^#=]*##\s*(.+)$/.exec(line);
    if (command)
      rows.push(
        row({ kind: 'command', text: `make ${command[1]}: ${one(command[2], 200)}`, rel: file.rel, line: i + 1 }),
      );
  });
}

function packageFile(file: Source, rows: Row[]): void {
  let json: unknown;
  try {
    json = JSON.parse(file.text);
  } catch {
    return;
  }
  if (!isObject(json)) return;
  if (isObject(json.scripts)) {
    const named = lineIndex(file.lines, quotedWords);
    for (const [name, value] of Object.entries(json.scripts)) {
      const script = shown(value);
      if (script === null) continue;
      const start = one(script, 12).slice(0, 8);
      const at = named.get(name)?.find((i) => file.lines[i].includes(start)) ?? 0;
      rows.push(
        row({
          kind: 'command',
          text: `npm script ${name} (${file.rel}): ${one(script, 200)}`,
          rel: file.rel,
          line: at + 1,
        }),
      );
    }
  }
  if (isObject(json.engines)) {
    const needs = Object.entries(json.engines).flatMap(([name, value]) => {
      const range = shown(value);
      return range === null ? [] : [`${name} ${range}`];
    });
    if (needs.length)
      rows.push(row({ kind: 'version', text: `${file.rel} needs ${needs.join(', ')}`, rel: file.rel, line: 1 }));
  }
}

export function settings(files: readonly Source[]): Row[] {
  const rows: Row[] = [];
  for (const file of files) {
    if (file.base === 'Makefile' || file.suffix === '.mk') makefile(file, rows);
    if (file.base === 'package.json') packageFile(file, rows);
  }
  return rows;
}
