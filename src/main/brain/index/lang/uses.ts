import type { FnInfoRow, RawUse, SymbolRow } from '../store';
import { defaultName } from './walk';
import type { LangSpec, SyntaxNode, UseDraft } from './types';

/** The most uses kept for one file; a file past this keeps the first ones read. */
export const MAX_USES = 20_000;
const MAX_NAME = 120;
const PATH = /^[\w$@.:\\#]+$/;

const clean = (s: string): string => s.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);

/** The text before a name when it is a plain path (`pkg`, `this`, `a.b`, `Foo::Bar`); `?` when it is any other expression; empty when absent. */
export function pathText(n: SyntaxNode | null | undefined): string {
  if (!n) return '';
  const t = n.text.replace(/\s+/g, '').replace(/\?\./g, '.').replace(/->/g, '.');
  return t.length <= 80 && PATH.test(t) ? t : '?';
}

/** The last part of a dotted or `::` path. */
export const lastPart = (t: string): string =>
  t
    .split(/::|\.|\\/)
    .filter(Boolean)
    .pop() ?? t;

export const call = (name: string | undefined, qualifier: string | undefined, node: SyntaxNode): UseDraft[] =>
  name ? [{ name: clean(name), qualifier: qualifier ?? '', kind: 'call', node }] : [];

/** How a grammar writes a function passed or stored as a value: a bare name, or an `object.name` expression. */
export interface ValueShape {
  ident: ReadonlySet<string>;
  /** Node type to the fields that hold the object and the name. */
  members?: Readonly<Record<string, { object: string; name: string }>>;
}

/** The value use a node is, if it has the shape of a name or an `object.name`. A `argument` wrapper is looked through. */
export function valueOf(n: SyntaxNode | null | undefined, shape: ValueShape): UseDraft[] {
  if (!n) return [];
  if (n.type === 'argument' && n.namedChildCount === 1) return valueOf(n.namedChildren[0], shape);
  if (shape.ident.has(n.type)) return n.text ? [{ name: clean(n.text), qualifier: '', kind: 'value', node: n }] : [];
  const m = shape.members?.[n.type];
  if (m) {
    const name = n.childForFieldName(m.name);
    if (name)
      return [{ name: clean(name.text), qualifier: pathText(n.childForFieldName(m.object)), kind: 'value', node: n }];
  }
  return [];
}

/** Every named child of a node (an argument list, an expression list) as a value use. */
export const valuesOf = (list: SyntaxNode | null | undefined, shape: ValueShape): UseDraft[] =>
  list ? list.namedChildren.flatMap((c) => valueOf(c, shape)) : [];

export interface UsesResult {
  uses: RawUse[];
  fnInfo: FnInfoRow[];
}

interface Frame {
  node: SyntaxNode;
  exit: boolean;
}

/**
 * The names each function or method of a file uses, read from the syntax tree, so a name in a comment or a string is never one.
 * A function is one of `symbols` (matched by its start line and name); code in a function nested inside it is the outer one's.
 * The owner of a function is the nearest enclosing class-like symbol, or what the grammar says (the Go receiver).
 */
export function collectUses(root: SyntaxNode, spec: LangSpec, symbols: readonly SymbolRow[]): UsesResult {
  const u = spec.uses;
  const uses: RawUse[] = [];
  const fnInfo: FnInfoRow[] = [];
  if (!u) return { uses, fnInfo };
  const wanted = new Set(
    symbols.filter((s) => s.kind === 'function' || s.kind === 'method').map((s) => `${s.startLine}:${s.name}`),
  );
  const done = new Set<string>();
  const owners: { node: SyntaxNode; name: string }[] = [];
  const fns: { node: SyntaxNode; name: string; line: number; types?: Map<string, string> }[] = [];
  const stack: Frame[] = [{ node: root, exit: false }];
  while (stack.length > 0) {
    const { node: n, exit } = stack.pop()!;
    if (exit) {
      if (fns.length > 0 && fns[fns.length - 1].node.id === n.id) fns.pop();
      if (owners.length > 0 && owners[owners.length - 1].node.id === n.id) owners.pop();
      continue;
    }
    stack.push({ node: n, exit: true });
    const defKind = spec.defs[n.type];
    let fnName: string | undefined;
    if (defKind) {
      const raw = (spec.name ?? defaultName)(n);
      const name = raw ? clean(raw) : '';
      if (name && spec.containers.has(defKind)) owners.push({ node: n, name });
      if (name) fnName = name;
    } else {
      const raw = u.callableName?.(n);
      if (raw) fnName = clean(raw);
    }
    if (fnName) {
      const line = n.startPosition.row + 1;
      const key = `${line}:${fnName}`;
      if (wanted.has(key) && !done.has(key)) {
        done.add(key);
        const inner = u.types?.(n);
        const outer = fns[fns.length - 1]?.types; // a function inside another sees the names of the outer one
        fns.push({
          node: n,
          name: fnName,
          line,
          types: inner && outer ? new Map([...outer, ...inner]) : (inner ?? outer),
        });
        const fromTree =
          owners.length > 0 && owners[owners.length - 1].node.id !== n.id ? owners[owners.length - 1].name : '';
        fnInfo.push({
          startLine: line,
          name: fnName,
          owner: clean(u.owner?.(n, fnName) ?? fromTree),
          receiver: clean(u.receiver?.(n) ?? ''),
        });
      }
    }
    const cur = fns[fns.length - 1];
    if (cur && uses.length < MAX_USES) {
      for (const d of u.at(n) ?? []) {
        if (!d.name) continue;
        const q = d.qualifier ?? '';
        const recvType = d.kind === 'call' && q !== '' && q !== '?' ? (cur.types?.get(q) ?? '') : '';
        uses.push({
          callerName: cur.name,
          callerLine: cur.line,
          name: d.name,
          qualifier: q,
          kind: d.kind,
          line: d.node.startPosition.row + 1,
          scan: false,
          recvType,
        });
      }
    }
    const kids = n.namedChildren;
    for (let i = kids.length - 1; i >= 0; i--) stack.push({ node: kids[i], exit: false });
  }
  return { uses, fnInfo };
}
