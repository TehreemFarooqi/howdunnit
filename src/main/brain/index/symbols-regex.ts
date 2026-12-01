import type { SymbolKind, SymbolRow } from './store';

const STOP = new Set([
  'main',
  'init',
  'test',
  'tests',
  'self',
  'this',
  'that',
  'true',
  'false',
  'none',
  'null',
  'string',
  'error',
  'value',
  'name',
  'data',
  'type',
  'return',
  'import',
  'export',
  'default',
  'function',
  'class',
  'const',
  'func',
]);
const MAX = 400;

/** Offset to 1-based line number, by binary search over line starts. */
function lineOf(text: string): (offset: number) => number {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return (o) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= o) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

/** Words that can stand before a type's keyword (`public final class`, `private struct`); without them most Swift and Kotlin types are missed. */
const MODS = String.raw`(?:(?:export|default|public|private|protected|internal|fileprivate|open|final|abstract|sealed|data|static|inner|pub|indirect)\s+)*`;

const PATTERNS: { re: RegExp; kind: SymbolKind }[] = [
  { re: /^[ \t]*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*)/gm, kind: 'function' },
  { re: new RegExp(String.raw`^[ \t]*${MODS}(?:enum\s+)?class\s+([A-Za-z_$][\w$]*)`, 'gm'), kind: 'class' },
  {
    re: new RegExp(String.raw`^[ \t]*${MODS}(?:interface|trait|protocol)\s+([A-Za-z_$][\w$]*)`, 'gm'),
    kind: 'interface',
  },
  {
    re: new RegExp(String.raw`^[ \t]*${MODS}(?:enum|struct|record|object)\s+([A-Za-z_$][\w$]*)`, 'gm'),
    kind: 'struct',
  },
  { re: new RegExp(String.raw`^[ \t]*${MODS}typealias\s+([A-Za-z_$][\w$]*)`, 'gm'), kind: 'type' },
  { re: /^[ \t]*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/gm, kind: 'function' },
  {
    re: /^[ \t]*(?:private\s+|public\s+|internal\s+|override\s+|suspend\s+)*fun\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?([A-Za-z_]\w*)/gm,
    kind: 'function',
  },
  { re: /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/gm, kind: 'function' },
  // Swift methods are indented inside their type.
  {
    re: /^[ \t]+(?:(?:public|private|internal|fileprivate|open|static|class|final|override|mutating|nonmutating|convenience|@\w+(?:\([^)]*\))?)\s+)*func\s+([A-Za-z_]\w*)/gm,
    kind: 'function',
  },
  { re: /^[ \t]*(?:async\s+)?def\s+([A-Za-z_]\w*)/gm, kind: 'function' },
  { re: /^[ \t]*(?:sub|proc|procedure)\s+([A-Za-z_]\w*)/gim, kind: 'function' },
  {
    re: /^[ \t]*CREATE\s+(?:OR\s+(?:REPLACE|ALTER)\s+)?(?:TABLE|VIEW|FUNCTION|PROCEDURE|PROC|INDEX|TRIGGER|TYPE)\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w."`[\]]+)/gim,
    kind: 'type',
  },
];

/** Names a file defines, found by line patterns. Only the start line is known, so `endLine` equals `startLine`. */
export function regexSymbols(_rel: string, text: string): SymbolRow[] {
  const at = lineOf(text);
  const seen = new Set<string>();
  const out: SymbolRow[] = [];
  for (const { re, kind } of PATTERNS) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      const name = m[1].replace(/[`"[\]]/g, '');
      if (name.length < 3 || STOP.has(name.toLowerCase())) continue;
      const line = at(m.index ?? 0);
      const key = `${name}@${line}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ name: name.slice(0, 120), kind, startLine: line, endLine: line, depth: 0 });
    }
  }
  return out.sort((a, b) => a.startLine - b.startLine).slice(0, MAX);
}

/** Top-level keys of YAML, JSON and TOML/INI files: what a configuration file is about. */
export function configKeys(rel: string, text: string): SymbolRow[] {
  const at = lineOf(text);
  const out: SymbolRow[] = [];
  const add = (re: RegExp): void => {
    for (const m of text.matchAll(re))
      out.push({ name: m[1] ?? m[2], kind: 'key', startLine: at(m.index ?? 0), endLine: at(m.index ?? 0), depth: 0 });
  };
  if (/\.json$/i.test(rel)) add(/^(?: {2}|\t)"([^"\n]{1,60})"\s*:/gm);
  else if (/\.ya?ml$/i.test(rel)) add(/^([A-Za-z_][\w.-]{0,60}):/gm);
  else if (/\.(toml|ini|cfg|conf)$/i.test(rel)) add(/^[ \t]*(?:\[([^\]\n]{1,60})\]|([A-Za-z_][\w.-]{0,60})[ \t]*=)/gm);
  return out.slice(0, 60);
}
