import { commentRanges, scannedCommentRanges } from './comments';
import type { CommentRange } from './store/types';
import { SPECS } from './lang';
import { LANGUAGES } from './lang/registry';
import { collectUses } from './lang/uses';
import { collectSymbols } from './lang/walk';
import { grammarFor, parseTree } from './parse/runtime';
import type { Node as SyntaxNode } from 'web-tree-sitter';
import type { AliasRow, FieldRow, FnInfoRow, ImportRow, RawUse, SymbolRow } from './store';
import { configKeys, regexSymbols } from './symbols-regex';
import { regexUses } from './uses-regex';

export type FileRole = 'code' | 'config' | 'other';
export type FactsMethod = 'tree-sitter' | 'regex' | 'keys' | 'none';

export interface FileFacts {
  lang: string;
  role: FileRole;
  method: FactsMethod;
  symbols: SymbolRow[];
  imports: ImportRow[];
  /** The names each function uses (calls, constructions, values), who owns each function and the names its imports give the file; absent for a file that has none. */
  uses?: RawUse[];
  fnInfo?: FnInfoRow[];
  fields?: FieldRow[];
  aliases?: AliasRow[];
  /** The package the file declares, for the languages whose package name is not its folder's (Go). */
  pkg?: string;
  /** Where the comments of a parsed file are (see comments.ts); absent for a file that was not parsed. */
  comments?: CommentRange[];
}

export const MAX_SYMBOLS = 400;
// Configuration modules written in a programming language (config.ts, settings.py) and data files that configure things.
const NAMED_CONFIG = /(^|\/)(settings|config|configuration|options|env)[\w.-]*\.(py|ts|js|go|rb|cs)$/i;
const DATA_CONFIG =
  /(^|\/)(package\.json|pyproject\.toml|go\.mod|Cargo\.toml|Dockerfile[\w.-]*|docker-compose[\w.-]*\.ya?ml|compose\.ya?ml|Makefile|\.env\.example)$|\.(json|ya?ml|toml|ini|cfg|conf)$/i;
const REGEX_CODE =
  /\.(kt|kts|swift|scala|lua|dart|sh|ps1|vue|svelte|sql|pl|ex|exs|erl|hs|clj|r|m|mm|groovy|gradle|zig|nim|vb)$/i;
const CONFIG_REF = /["'`]([\w./-]{1,80}\.(?:json|ya?ml|toml|ini|cfg|conf|env))["'`]/g;

/** What kind of file this is, by name: configuration, then code. */
export function roleOf(rel: string): FileRole {
  if (DATA_CONFIG.test(rel) || NAMED_CONFIG.test(rel)) return 'config';
  if (grammarFor(rel) || REGEX_CODE.test(rel)) return 'code';
  return 'other';
}

const extOf = (rel: string): string => /\.([A-Za-z0-9]+)$/.exec(rel)?.[1].toLowerCase() ?? 'text';

/** The language name a file is stored under: its grammar, or else its extension. */
export const langOf = (rel: string): string => grammarFor(rel) ?? extOf(rel);

function configRefs(text: string): ImportRow[] {
  const specs = new Set<string>();
  for (const m of text.matchAll(CONFIG_REF)) {
    if (specs.size >= 10) break;
    specs.add(m[1]);
  }
  return [...specs].map((spec) => ({ spec, kind: 'config' as const }));
}

const uniqueImports = (rows: ImportRow[]): ImportRow[] => [
  ...new Map(rows.map((r) => [`${r.kind}:${r.spec}`, r])).values(),
];

/**
 * The facts of one file. `text` must already be redacted (line breaks kept): symbol names, headings and import specs
 * are copied out of it. Never throws; anything the parser cannot do falls back to line patterns.
 *
 * `withTree` is handed the syntax tree of a file that has one, so that nothing parses it twice; the tree is freed after the
 * call. A failure in it is left to the caller's own fallback.
 *
 * UNREDACTED: the returned symbol names, heading titles and import specs are raw file content. The caller must redact
 * the text first (`redactPatterns`) and then run every name, title and spec through the full secretlint redaction, on
 * its original letter case, before storing or showing any of them. This function does not do that itself.
 */
export async function extractFacts(
  rel: string,
  text: string,
  withTree?: (root: SyntaxNode) => void,
): Promise<FileFacts> {
  const role = roleOf(rel);
  const base = { lang: langOf(rel), role, imports: [] as ImportRow[] };
  try {
    // A configuration module in a programming language (config.ts) still goes through the parser below.
    if (role === 'config' && !grammarFor(rel)) {
      const symbols = configKeys(rel, text);
      return { ...base, method: symbols.length ? 'keys' : 'none', symbols };
    }
    if (role === 'other') return { ...base, method: 'none', symbols: [] };

    const grammar = grammarFor(rel);
    const spec = grammar ? SPECS[grammar] : undefined;
    if (grammar && spec) {
      const tree = await parseTree(grammar, text);
      if (tree) {
        try {
          try {
            withTree?.(tree.root);
          } catch {
            // What the caller wanted from the tree must not cost the file its symbols.
          }
          const symbols = collectSymbols(tree.root, spec, MAX_SYMBOLS);
          if (symbols.length > 0 || !tree.root.hasError) {
            const { uses, fnInfo } = collectUses(tree.root, spec, symbols);
            return {
              ...base,
              method: 'tree-sitter',
              symbols,
              imports: uniqueImports([...spec.imports(tree.root), ...configRefs(text)]),
              uses,
              fnInfo,
              fields: spec.fields?.(tree.root) ?? [],
              aliases: spec.aliases?.(tree.root) ?? [],
              pkg: spec.packageName?.(tree.root),
              comments: commentRanges(tree.root, LANGUAGES[grammar].extraComments) ?? [],
            };
          }
        } finally {
          tree.dispose();
        }
      }
    }
    // No grammar: the comments of the languages a string-aware scan can follow (index/comments.ts) are still found.
    const symbols = regexSymbols(rel, text).slice(0, MAX_SYMBOLS);
    return {
      ...base,
      method: 'regex',
      symbols,
      imports: configRefs(text),
      uses: role === 'code' ? regexUses(text, symbols) : [],
      comments: scannedCommentRanges(rel, text) ?? [],
    };
  } catch {
    // Last resort after any failure past classification: keep what the line patterns can find.
    try {
      if (role === 'code' || role === 'config')
        return {
          ...base,
          method: 'regex',
          symbols: regexSymbols(rel, text).slice(0, MAX_SYMBOLS),
          imports: configRefs(text),
        };
    } catch {
      // fall through
    }
    return { ...base, method: 'none', symbols: [] };
  }
}
