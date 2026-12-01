import type { ImportRow } from '../store';
import type { LangSpec, SyntaxNode, UseDraft } from './types';
import { csharpTypes } from './receiver-types';
import { call, lastPart, pathText, valueOf, valuesOf, type ValueShape } from './uses';

const VALUE: ValueShape = {
  ident: new Set(['identifier']),
  members: { member_access_expression: { object: 'expression', name: 'name' } },
};
/** `Run<T>` is `Run`. */
const plain = (n: SyntaxNode | null): string | undefined =>
  n?.type === 'generic_name' ? n.namedChildren[0]?.text : n?.text;

export const csharp: LangSpec = {
  defs: {
    namespace_declaration: 'module',
    file_scoped_namespace_declaration: 'module',
    class_declaration: 'class',
    interface_declaration: 'interface',
    struct_declaration: 'struct',
    record_declaration: 'class',
    enum_declaration: 'enum',
    method_declaration: 'method',
    constructor_declaration: 'method',
    property_declaration: 'property',
  },
  containers: new Set(['module', 'class', 'struct', 'interface']),
  wrappers: new Set(['compilation_unit', 'declaration_list']),
  imports(root: SyntaxNode): ImportRow[] {
    return root
      .descendantsOfType('using_directive')
      .map((n) => n.namedChildren.filter((c) => c.type === 'qualified_name' || c.type === 'identifier').pop()?.text) // alias first, target last
      .filter((t): t is string => !!t)
      .map((spec) => ({ spec, kind: 'import' as const }));
  },
  uses: {
    types: csharpTypes,
    typedReceivers: true,
    selfNames: new Set(['this']),
    implicitSelf: true,
    at(n: SyntaxNode): UseDraft[] | undefined {
      switch (n.type) {
        case 'invocation_expression': {
          const f = n.childForFieldName('function');
          const head =
            f?.type === 'member_access_expression'
              ? call(plain(f.childForFieldName('name')), pathText(f.childForFieldName('expression')), n)
              : f?.type === 'identifier' || f?.type === 'generic_name'
                ? call(plain(f), '', n)
                : [];
          return [...head, ...valuesOf(n.childForFieldName('arguments'), VALUE)];
        }
        case 'object_creation_expression': {
          const t = n.childForFieldName('type');
          const text = t ? t.text.replace(/<.*$/s, '') : '';
          return [
            ...call(
              text ? lastPart(text) : undefined,
              text.includes('.') ? text.slice(0, text.lastIndexOf('.')) : '',
              n,
            ),
            ...valuesOf(n.childForFieldName('arguments'), VALUE),
          ];
        }
        case 'assignment_expression':
          return valueOf(n.childForFieldName('right'), VALUE);
        case 'equals_value_clause':
          return valueOf(n.namedChildren[0], VALUE);
        default:
          return undefined;
      }
    },
  },
};
