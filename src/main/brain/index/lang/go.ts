import type { AliasRow, ImportRow, SymbolKind } from '../store';
import type { LangSpec, SyntaxNode, UseDraft } from './types';
import { goFields, goTypes } from './receiver-types';
import { call, pathText, valueOf, valuesOf, type ValueShape } from './uses';

const VALUE: ValueShape = {
  ident: new Set(['identifier']),
  members: { selector_expression: { object: 'operand', name: 'field' } },
};

/** The name of the type a method is declared on: `func (s *Svc[T]) Run()` is `Svc`. */
function receiverType(n: SyntaxNode): string | undefined {
  const r = n.childForFieldName('receiver');
  const t = r?.descendantsOfType('type_identifier')[0];
  return t?.text;
}

export const go: LangSpec = {
  defs: { function_declaration: 'function', method_declaration: 'function', type_spec: 'type', type_alias: 'type' },
  containers: new Set(),
  wrappers: new Set(['source_file', 'type_declaration']),
  refine(n: SyntaxNode, kind: SymbolKind): SymbolKind {
    if (n.type !== 'type_spec') return kind;
    const t = n.childForFieldName('type')?.type;
    return t === 'struct_type' ? 'struct' : t === 'interface_type' ? 'interface' : 'type';
  },
  imports(root: SyntaxNode): ImportRow[] {
    return root
      .descendantsOfType('import_spec')
      .map((n) => n.childForFieldName('path')?.text)
      .filter((t): t is string => !!t)
      .map((t) => ({ spec: t.slice(1, -1), kind: 'import' as const }));
  },
  fields: goFields,
  packageName(root: SyntaxNode): string | undefined {
    return root.descendantsOfType('package_clause')[0]?.namedChildren[0]?.text;
  },
  aliases(root: SyntaxNode): AliasRow[] {
    const out: AliasRow[] = [];
    for (const n of root.descendantsOfType('import_spec')) {
      const alias = n.childForFieldName('name')?.text;
      const path = n.childForFieldName('path')?.text;
      if (alias && path && alias !== '_' && alias !== '.')
        out.push({ alias, spec: path.slice(1, -1), member: false, name: '' });
    }
    return out;
  },
  uses: {
    types: goTypes,
    typedReceivers: true,
    selfNames: new Set(),
    owner: (n) => (n.type === 'method_declaration' ? receiverType(n) : undefined),
    receiver(n: SyntaxNode): string | undefined {
      if (n.type !== 'method_declaration') return undefined;
      return n.childForFieldName('receiver')?.descendantsOfType('parameter_declaration')[0]?.childForFieldName('name')
        ?.text;
    },
    at(n: SyntaxNode): UseDraft[] | undefined {
      switch (n.type) {
        case 'call_expression': {
          const f = n.childForFieldName('function');
          const head =
            f?.type === 'identifier'
              ? call(f.text, '', n)
              : f?.type === 'selector_expression'
                ? call(f.childForFieldName('field')?.text, pathText(f.childForFieldName('operand')), n)
                : [];
          return [...head, ...valuesOf(n.childForFieldName('arguments'), VALUE)];
        }
        case 'composite_literal': {
          const t = n.childForFieldName('type');
          if (t?.type === 'type_identifier') return call(t.text, '', n);
          if (t?.type === 'qualified_type')
            return call(t.childForFieldName('name')?.text, t.childForFieldName('package')?.text, n);
          return undefined;
        }
        case 'keyed_element': {
          const parts = n.namedChildren;
          return parts.length === 2 ? valueOf(parts[1].namedChildren[0], VALUE) : undefined;
        }
        case 'short_var_declaration':
        case 'assignment_statement':
          return valuesOf(n.childForFieldName('right'), VALUE);
        case 'var_spec':
          return valuesOf(n.childForFieldName('value'), VALUE);
        default:
          return undefined;
      }
    },
  },
};
