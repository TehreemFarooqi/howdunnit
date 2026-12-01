import type { ImportRow } from '../store';
import type { LangSpec, SyntaxNode, UseDraft } from './types';
import { call, lastPart, pathText, valueOf, valuesOf, type ValueShape } from './uses';

const VALUE: ValueShape = { ident: new Set(['identifier']) };

export const ruby: LangSpec = {
  defs: { method: 'function', singleton_method: 'function', class: 'class', module: 'module' },
  containers: new Set(['class', 'module']),
  wrappers: new Set(['program', 'body_statement']),
  imports(root: SyntaxNode): ImportRow[] {
    const out: ImportRow[] = [];
    for (const n of root.descendantsOfType('call')) {
      const method = n.childForFieldName('method')?.text;
      if (method !== 'require' && method !== 'require_relative') continue;
      const arg = n.childForFieldName('arguments')?.namedChildren[0];
      if (arg?.type !== 'string') continue;
      const path = arg.text.slice(1, -1);
      out.push({ spec: method === 'require_relative' && !path.startsWith('.') ? `./${path}` : path, kind: 'import' });
    }
    return out;
  },
  uses: {
    selfNames: new Set(['self']),
    implicitSelf: true,
    at(n: SyntaxNode): UseDraft[] | undefined {
      switch (n.type) {
        case 'call': {
          const method = n.childForFieldName('method')?.text;
          const recv = n.childForFieldName('receiver');
          const args = n.childForFieldName('arguments');
          if (method === 'new' && recv && (recv.type === 'constant' || recv.type === 'scope_resolution')) {
            const t = recv.text;
            return [
              ...call(lastPart(t), t.includes('::') ? t.slice(0, t.lastIndexOf('::')) : '', n),
              ...valuesOf(args, VALUE),
            ];
          }
          const sym =
            method === 'method' && !recv ? args?.namedChildren.find((c) => c.type === 'simple_symbol') : undefined;
          const symbolUse: UseDraft[] = sym
            ? [{ name: sym.text.replace(/^:/, ''), qualifier: '', kind: 'value', node: sym }]
            : [];
          return [...call(method, recv ? pathText(recv) : '', n), ...valuesOf(args, VALUE), ...symbolUse];
        }
        case 'assignment':
          return valueOf(n.childForFieldName('right'), VALUE);
        default:
          return undefined;
      }
    },
  },
};
