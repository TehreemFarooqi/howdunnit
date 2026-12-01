import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join } from 'node:path';
import { Language, Parser, type Node as SyntaxNode } from 'web-tree-sitter';
import grammars from '../lang/grammars.json';

// Tree-sitter runs inside the index worker thread. It only parses: the text is a repository file that has already
// been redacted, and nothing in it is evaluated or imported. The grammar .wasm files come from @vscode/tree-sitter-wasm.

export type GrammarId = keyof typeof grammars;
export const GRAMMARS = Object.keys(grammars) as GrammarId[];
export const PARSE_TIMEOUT_MS = 2000;

// A Map, so that a file named `x.constructor` or `a.valueof` finds no grammar instead of a property every object has.
const BY_EXT: ReadonlyMap<string, GrammarId> = new Map(
  (Object.entries(grammars) as [GrammarId, string[]][]).flatMap(([id, exts]) => exts.map((e) => [e, id] as const)),
);

export function grammarFor(rel: string): GrammarId | undefined {
  const m = /\.([A-Za-z0-9]+)$/.exec(rel);
  return m ? BY_EXT.get(m[1].toLowerCase()) : undefined;
}

export interface ParsedTree {
  readonly root: SyntaxNode;
  /** Frees the tree's WebAssembly memory. Safe to call twice. */
  dispose(): void;
}

const req = createRequire(__filename);
let ready: Promise<void> | undefined;
const parsers = new Map<GrammarId, Promise<Parser>>();
const failures = new Set<GrammarId>();
const BUNDLED_DIR = join(__dirname, 'grammars'); // out/main/grammars in the built app (scripts/copy-grammars.mjs)
// The built worker is a .js bundle; development, Vitest and tsx run the .ts source. A built app must never quietly use the
// dev-dependency copy of the grammars, so built mode requires the bundled folder and fails loudly without it.
const BUILT = extname(__filename) === '.js';

/** A .wasm the runtime or a grammar needs: the bundled copy when the folder has it; in development the package copy; in built mode a thrown error. */
export function runtimeFile(name: string, bundledDir: string = BUNDLED_DIR, requireBundled: boolean = BUILT): string {
  const bundled = join(bundledDir, name);
  if (existsSync(bundled)) return bundled;
  if (requireBundled)
    throw new Error(
      `${name} not found in ${bundledDir}: the built app must ship its tree-sitter files (npm run build runs scripts/copy-grammars.mjs)`,
    );
  return name === 'web-tree-sitter.wasm'
    ? join(dirname(req.resolve('web-tree-sitter')), name)
    : req.resolve(`@vscode/tree-sitter-wasm/wasm/${name}`);
}

/** The grammar's .wasm: the bundled copy when the folder has it (the built app), else the file inside the package (development, tests). */
export function grammarFile(g: GrammarId, bundledDir: string = BUNDLED_DIR, requireBundled: boolean = BUILT): string {
  return runtimeFile(`tree-sitter-${g}.wasm`, bundledDir, requireBundled);
}

/** Grammars whose .wasm could not be loaded in this process. A packaging fault shows up here instead of as silent regex fallback. */
export function grammarLoadFailures(): string[] {
  return [...failures].sort();
}

function init(): Promise<void> {
  // The Emscripten runtime asks for its own .wasm by name: the bundled copy in the built app, the package folder in development.
  const locateFile = (name: string): string => runtimeFile(name);
  ready ??= Parser.init({ locateFile }).catch((err: unknown) => {
    ready = undefined; // a failed init may be retried
    throw err;
  });
  return ready;
}

function parserFor(grammar: GrammarId): Promise<Parser> {
  let p = parsers.get(grammar);
  if (!p) {
    p = (async () => {
      const language = await Language.load(grammarFile(grammar));
      const parser = new Parser();
      parser.setLanguage(language);
      return parser;
    })();
    parsers.set(grammar, p);
    p.catch(() => {
      parsers.delete(grammar);
      failures.add(grammar);
    });
  }
  return p;
}

/**
 * Parse `text` with `grammar`. Returns null when the parse is cancelled by the timeout, fails, or the grammar cannot be
 * loaded: the caller then falls back to the regex extractor. Never throws.
 */
export async function parseTree(grammar: GrammarId, text: string): Promise<ParsedTree | null> {
  try {
    try {
      await init();
    } catch (err) {
      failures.add(grammar); // the shared runtime could not start: every grammar is unusable, and the report must say so
      throw err;
    }
    const parser = await parserFor(grammar);
    const started = performance.now();
    // Returning true from the progress callback cancels the parse (checked against web-tree-sitter 0.26.13; the same on 0.25.10).
    const tree = parser.parse(text, null, { progressCallback: () => performance.now() - started > PARSE_TIMEOUT_MS });
    if (!tree) {
      parser.reset();
      return null;
    }
    let disposed = false;
    return {
      root: tree.rootNode,
      dispose() {
        if (disposed) return;
        disposed = true;
        tree.delete();
      },
    };
  } catch {
    return null;
  }
}
