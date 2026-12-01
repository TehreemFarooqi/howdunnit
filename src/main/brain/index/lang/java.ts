import type { ImportRow } from '../store';
import type { LangSpec, SyntaxNode, UseDraft } from './types';
import { javaTypes } from './receiver-types';
import { call, lastPart, pathText, valueOf, valuesOf, type ValueShape } from './uses';

const VALUE: ValueShape = {
  ident: new Set(['identifier']),
  members: { field_access: { object: 'object', name: 'field' } },
};

export const java: LangSpec = {
  defs: {
    class_declaration: 'class',
    interface_declaration: 'interface',
    enum_declaration: 'enum',
    record_declaration: 'class',
    annotation_type_declaration: 'interface',
    method_declaration: 'method',
    constructor_declaration: 'method',
  },
  containers: new Set(['class', 'interface', 'enum']),
  wrappers: new Set(['program', 'class_body', 'interface_body', 'enum_body', 'enum_body_declarations']),
  imports(root: SyntaxNode): ImportRow[] {
    return root.descendantsOfType('import_declaration').flatMap((n) => {
      const name = n.namedChildren.find((c) => c.type === 'scoped_identifier' || c.type === 'identifier')?.text;
      if (!name) return [];
      const wildcard = n.namedChildren.some((c) => c.type === 'asterisk');
      return [{ spec: wildcard ? `${name}.*` : name, kind: 'import' as const }];
    });
  },
  uses: {
    types: javaTypes,
    typedReceivers: true,
    selfNames: new Set(['this']),
    implicitSelf: true,
    at(n: SyntaxNode): UseDraft[] | undefined {
      switch (n.type) {
        case 'method_invocation':
          return [
            ...call(n.childForFieldName('name')?.text, pathText(n.childForFieldName('object')), n),
            ...valuesOf(n.childForFieldName('arguments'), VALUE),
          ];
        case 'object_creation_expression': {
          const t = n.childForFieldName('type');
          const name = t?.type === 'type_identifier' ? t.text : t ? lastPart(t.text.replace(/<.*$/s, '')) : undefined;
          const scope = t?.type === 'scoped_type_identifier' ? t.text.slice(0, t.text.lastIndexOf('.')) : '';
          return [...call(name, scope, n), ...valuesOf(n.childForFieldName('arguments'), VALUE)];
        }
        case 'method_reference': {
          const kids = n.namedChildren;
          return kids.length >= 2
            ? [{ name: kids[kids.length - 1].text, qualifier: pathText(kids[0]), kind: 'value', node: n }]
            : undefined;
        }
        case 'assignment_expression':
          return valueOf(n.childForFieldName('right'), VALUE);
        case 'variable_declarator':
          return valueOf(n.childForFieldName('value'), VALUE);
        default:
          return undefined;
      }
    },
  },
};
