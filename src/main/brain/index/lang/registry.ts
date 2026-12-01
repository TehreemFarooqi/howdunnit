import type { CommentRange } from '../store/types';
import { docstringSpans } from '../comments';
import {
  cppImport,
  ecmaImport,
  goImport,
  javaImport,
  phpImport,
  pythonImport,
  rubyImport,
  rustImport,
  type PathIndex,
} from '../import-resolve';
import type { GrammarId } from '../parse/runtime';
import { cpp } from './cpp';
import { csharp } from './csharp';
import { ecma } from './ecma';
import { go } from './go';
import grammars from './grammars.json';
import { java } from './java';
import { php } from './php';
import { python } from './python';
import { ruby } from './ruby';
import { rust } from './rust';
import type { LangSpec, SyntaxNode } from './types';

export type { GrammarId };

export interface LanguageDef {
  readonly spec: LangSpec;
  /** Project files an import of this language points at; absent: the index keeps no import edges for the language (C# namespaces name no file). */
  readonly resolveImport?: (fromRel: string, spec: string, ix: PathIndex) => string[];
  /** Comment spans the grammar does not mark as comment nodes (Python's docstrings). */
  readonly extraComments?: (root: SyntaxNode) => CommentRange[];
}

/**
 * What the index reads from each grammar and how its imports resolve; the grammar list and each grammar's file extensions are
 * grammars.json, which the build also reads to copy the grammar files. A grammar without an entry here does not compile.
 * Plain C is parsed with the C++ grammar (not claimed as C support until measured), so its extensions sit under `cpp`.
 */
export const LANGUAGES: { readonly [G in GrammarId]: LanguageDef } = {
  typescript: { spec: ecma, resolveImport: ecmaImport },
  tsx: { spec: ecma, resolveImport: ecmaImport },
  javascript: { spec: ecma, resolveImport: ecmaImport },
  python: { spec: python, resolveImport: pythonImport, extraComments: docstringSpans },
  go: { spec: go, resolveImport: goImport },
  rust: { spec: rust, resolveImport: rustImport },
  java: { spec: java, resolveImport: javaImport },
  'c-sharp': { spec: csharp },
  cpp: { spec: cpp, resolveImport: cppImport },
  ruby: { spec: ruby, resolveImport: rubyImport },
  php: { spec: php, resolveImport: phpImport },
};

export const GRAMMAR_EXTENSIONS: { readonly [G in GrammarId]: readonly string[] } = grammars;
