import { one, type Row, type Source, row } from './source';

// Container images, and the versions of languages and tools a project asks for.

const INSTRUCTIONS = [
  ['USER', 'runs as user'],
  ['EXPOSE', 'listens on'],
  ['ENTRYPOINT', 'starts'],
  ['CMD', 'with the command'],
] as const;

function image(file: Source, rows: Row[]): void {
  const got = (word: string): Array<{ line: number; value: string }> => {
    const is = new RegExp(`^\\s*${word}\\s`, 'i');
    return file.lines.flatMap((l, i) => (is.test(l) ? [{ line: i + 1, value: l.replace(is, '').trim() }] : []));
  };
  const from = got('FROM');
  const parts = from.length ? [`built from ${from.map((f) => one(f.value, 70)).join(', then ')}`] : [];
  for (const [word, says] of INSTRUCTIONS) {
    const last = got(word).at(-1);
    if (last) parts.push(`${says} ${one(last.value, 110)}`);
  }
  if (parts.length)
    rows.push(
      row({
        kind: 'image',
        text: `Container image ${file.rel}: ${parts.join('; ')}`,
        rel: file.rel,
        line: from[0]?.line ?? 1,
      }),
    );
}

const DECLARED = [
  [/^go (\d[\d.]+)\s*$/m, 'Go version in go.mod: '],
  [/^\/\/\s*swift-tools-version:\s*([\d.]+)/m, 'Swift tools version: '],
  [/^requires-python\s*=\s*"([^"]+)"/m, 'Python version needed: '],
] as const;
const DECLARING = new Set(['go.mod', 'Package.swift', 'pyproject.toml']);
const VERSION_FILES = new Set(['.nvmrc', '.python-version', '.tool-versions', 'versions.txt']);

function versions(file: Source, rows: Row[]): void {
  const add = (text: string, line: number): void => void rows.push(row({ kind: 'version', text, rel: file.rel, line }));
  if (DECLARING.has(file.base))
    for (const [pattern, says] of DECLARED) {
      const m = pattern.exec(file.text);
      if (m) add(`${says}${m[1]} (${file.rel})`, file.lineAt(m.index));
    }
  if (VERSION_FILES.has(file.base))
    file.lines.forEach((l, i) => {
      if (l.trim() && !l.startsWith('#')) add(`${file.rel}: ${one(l, 100)}`, i + 1);
    });
  if (file.base === 'libs.versions.toml') {
    const end = file.lines.findIndex((l) => l.includes('[libraries]'));
    file.lines.slice(0, end < 0 ? undefined : end).forEach((l, i) => {
      const m = /^([\w.-]+)\s*=\s*"([^"]+)"/.exec(l);
      if (m) add(`Version setting ${m[1]}: ${m[2]}`, i + 1);
    });
  }
}

export function imagesAndVersions(files: readonly Source[]): Row[] {
  const rows: Row[] = [];
  for (const file of files) {
    if (file.base.startsWith('Dockerfile') || file.base.endsWith('.Dockerfile')) image(file, rows);
    versions(file, rows);
  }
  return rows;
}
