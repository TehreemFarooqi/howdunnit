import type { SymbolRow } from '../store';
import type { LangSpec, SyntaxNode } from './types';

const MAX_DEPTH = 2;

export const defaultName = (n: SyntaxNode): string | undefined => n.childForFieldName('name')?.text;

const clean = (s: string): string => s.replace(/\s+/g, ' ').trim().slice(0, 120);

/**
 * Definitions found by walking only wrapper and container nodes: top-level declarations and the members of classes,
 * modules and the like. Function bodies are never entered, so nested helpers are not symbols and a large file stays cheap.
 */
export function collectSymbols(root: SyntaxNode, spec: LangSpec, limit: number): SymbolRow[] {
  const out: SymbolRow[] = [];
  // An explicit stack, not recursion: no input, however deeply nested, can overflow the call stack. Children are pushed
  // in reverse so they are popped in source order.
  const stack: { node: SyntaxNode; depth: number }[] = [];
  const pushChildren = (parent: SyntaxNode, depth: number): void => {
    const kids = parent.namedChildren;
    for (let i = kids.length - 1; i >= 0; i--) stack.push({ node: kids[i], depth });
  };
  pushChildren(root, 0);
  while (stack.length > 0 && out.length < limit) {
    const { node: c, depth } = stack.pop()!;
    const defKind = spec.defs[c.type];
    if (defKind) {
      const raw = (spec.name ?? defaultName)(c);
      const name = raw ? clean(raw) : '';
      if (name) {
        let kind = spec.refine ? spec.refine(c, defKind) : defKind;
        if (kind === 'function' && depth > 0) kind = 'method';
        out.push({ name, kind, startLine: c.startPosition.row + 1, endLine: c.endPosition.row + 1, depth });
      }
      if (spec.containers.has(defKind) && depth < MAX_DEPTH) pushChildren(c, depth + 1);
      continue;
    }
    const extra = spec.extra?.(c, depth);
    if (extra) {
      out.push(...extra);
      continue;
    }
    if (spec.wrappers.has(c.type)) pushChildren(c, depth);
  }
  return out.slice(0, limit);
}
