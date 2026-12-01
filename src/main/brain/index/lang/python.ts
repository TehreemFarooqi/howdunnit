import type { AliasRow, ImportRow } from '../store';
import type { LangSpec, SyntaxNode, UseDraft } from './types';
import { call, pathText, valueOf, type ValueShape } from './uses';

const VALUE: ValueShape = {
  ident: new Set(['identifier']),
  members: { attribute: { object: 'object', name: 'attribute' } },
};

export const python: LangSpec = {
  defs: { function_definition: 'function', class_definition: 'class' },
  containers: new Set(['class']),
  wrappers: new Set(['module', 'decorated_definition', 'block']),
  imports(root: SyntaxNode): ImportRow[] {
    const out: ImportRow[] = [];
    const add = (spec: string): void => void out.push({ spec, kind: 'import' });
    for (const n of root.descendantsOfType(['import_statement', 'import_from_statement'])) {
      if (n.type === 'import_statement') {
        for (const c of n.namedChildren) {
          const d = c.type === 'aliased_import' ? c.childForFieldName('name') : c;
          if (d?.type === 'dotted_name') add(d.text);
        }
        continue;
      }
      const mod = n.childForFieldName('module_name');
      if (!mod) continue;
      add(mod.text);
      for (const c of n.namedChildren) {
        if (c.id === mod.id) continue;
        const d = c.type === 'aliased_import' ? c.childForFieldName('name') : c;
        if (d?.type === 'dotted_name') add(mod.text.endsWith('.') ? mod.text + d.text : `${mod.text}.${d.text}`);
      }
    }
    return out;
  },
  aliases(root: SyntaxNode): AliasRow[] {
    const out: AliasRow[] = [];
    for (const n of root.descendantsOfType(['import_statement', 'import_from_statement'])) {
      if (n.type === 'import_statement') {
        for (const c of n.namedChildren) {
          if (c.type === 'aliased_import') {
            const name = c.childForFieldName('name')?.text;
            const alias = c.childForFieldName('alias')?.text;
            if (name && alias) out.push({ alias, spec: name, member: false, name: '' });
          } else if (c.type === 'dotted_name') out.push({ alias: c.text, spec: c.text, member: false, name: '' });
        }
        continue;
      }
      const mod = n.childForFieldName('module_name');
      if (!mod) continue;
      for (const c of n.namedChildren) {
        if (c.id === mod.id) continue;
        const d = c.type === 'aliased_import' ? c.childForFieldName('name') : c;
        if (d?.type !== 'dotted_name') continue;
        const alias = (c.type === 'aliased_import' ? c.childForFieldName('alias')?.text : undefined) ?? d.text;
        out.push({ alias, spec: mod.text, member: true, name: d.text });
        out.push({
          alias,
          spec: mod.text.endsWith('.') ? mod.text + d.text : `${mod.text}.${d.text}`,
          member: false,
          name: '',
        });
      }
    }
    return out;
  },
  uses: {
    selfNames: new Set(['self', 'cls']),
    at(n: SyntaxNode): UseDraft[] | undefined {
      switch (n.type) {
        case 'call': {
          const f = n.childForFieldName('function');
          const head =
            f?.type === 'identifier'
              ? call(f.text, '', n)
              : f?.type === 'attribute'
                ? call(f.childForFieldName('attribute')?.text, pathText(f.childForFieldName('object')), n)
                : [];
          const args = n.childForFieldName('arguments')?.namedChildren ?? [];
          return [
            ...head,
            ...args.flatMap((a) => valueOf(a.type === 'keyword_argument' ? a.childForFieldName('value') : a, VALUE)),
          ];
        }
        case 'assignment':
          return valueOf(n.childForFieldName('right'), VALUE);
        case 'pair':
          return valueOf(n.childForFieldName('value'), VALUE);
        default:
          return undefined;
      }
    },
  },
};
