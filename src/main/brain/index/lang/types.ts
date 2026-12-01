import type { Node as SyntaxNode } from 'web-tree-sitter';
import type { AliasRow, FieldRow, ImportRow, SymbolKind, SymbolRow } from '../store/types';

export type { SyntaxNode };

/** What to read from one grammar's syntax tree. Node-type names are the grammar's own. */
export interface LangSpec {
  /** Node types that define a symbol. */
  defs: Readonly<Record<string, SymbolKind>>;
  /** Kinds whose members are indexed too (a class's methods). */
  containers: ReadonlySet<SymbolKind>;
  /** Node types the walk passes through without recording them (an export statement, a class body). */
  wrappers: ReadonlySet<string>;
  name?(n: SyntaxNode): string | undefined;
  refine?(n: SyntaxNode, kind: SymbolKind): SymbolKind;
  /** Symbols from a node that is not a definition by type (`const f = () => {}`); undefined when the node is not handled. */
  extra?(n: SyntaxNode, depth: number): SymbolRow[] | undefined;
  imports(root: SyntaxNode): ImportRow[];
  /** What a grammar needs to find the names a function body uses (see uses.ts). */
  uses?: UseSpec;
  /** Names an import gives a file when they differ from the last part of its spec: `import x "pkg"`, `import a as b`, `{ a as b }`. */
  aliases?(root: SyntaxNode): AliasRow[];
  /** The fields the structs of a file declare, with their types; a method of the struct may be in another file. */
  fields?(root: SyntaxNode): FieldRow[];
  /** The package a file declares (Go `package log`), which can differ from its folder's name. */
  packageName?(root: SyntaxNode): string | undefined;
}

/** One name a function body uses, as read from one syntax node. `qualifier` is the text before the name (`pkg`, `self`, `a.b`), `?` when it is not a plain path. */
export interface UseDraft {
  name: string;
  qualifier?: string;
  kind: 'call' | 'value';
  node: SyntaxNode;
}

export interface UseSpec {
  /** Names that mean the function's own object (`self`, `this`, `$this`, `Self`). */
  selfNames: ReadonlySet<string>;
  /** A bare call inside a method is a call on the same object (Java, C#, Ruby, C++). */
  implicitSelf?: boolean;
  /** The calls, constructions and value uses this one node is. Called for every node inside a function body. */
  at(n: SyntaxNode): UseDraft[] | undefined;
  /** The name a node that is not a definition by type (`const f = () => {}`) gives the function it holds; the counterpart of `extra`. */
  callableName?(n: SyntaxNode): string | undefined;
  /** The type that owns a function when the tree around it does not say (the Go receiver, a C++ `A::run`). */
  owner?(n: SyntaxNode, name: string): string | undefined;
  /** The name a function gives its own object (the Go receiver). */
  receiver?(n: SyntaxNode): string | undefined;
  /** The declared type of each name a call can be made on inside one function (parameters, locals, fields); see receiver-types.ts. */
  types?(n: SyntaxNode): Map<string, string>;
  /** The grammar writes receiver types, so a receiver whose type is not known is never more than an ambiguous match. */
  typedReceivers?: boolean;
}
