import type { ImportRow } from '../store';
import { defaultName } from './walk';
import type { LangSpec, SyntaxNode, UseDraft } from './types';
import { rustFields, rustTypes } from './receiver-types';
import { call, pathText, valueOf, valuesOf, type ValueShape } from './uses';

const VALUE: ValueShape = {
  ident: new Set(['identifier']),
  members: { scoped_identifier: { object: 'path', name: 'name' } },
};

/** The call a function expression is: `f`, `m::f`, `x.f`, or one of them with turbofish type arguments. */
function callee(f: SyntaxNode | null, at: SyntaxNode): UseDraft[] {
  if (!f) return [];
  if (f.type === 'generic_function') return callee(f.childForFieldName('function'), at);
  if (f.type === 'identifier') return call(f.text, '', at);
  if (f.type === 'scoped_identifier')
    return call(f.childForFieldName('name')?.text, pathText(f.childForFieldName('path')), at);
  if (f.type === 'field_expression')
    return call(f.childForFieldName('field')?.text, pathText(f.childForFieldName('value')), at);
  return [];
}

export const rust: LangSpec = {
  defs: {
    function_item: 'function',
    function_signature_item: 'function',
    struct_item: 'struct',
    enum_item: 'enum',
    trait_item: 'trait',
    impl_item: 'class',
    mod_item: 'module',
    type_item: 'type',
    const_item: 'const',
    static_item: 'const',
    macro_definition: 'macro',
  },
  containers: new Set(['trait', 'class', 'module']),
  wrappers: new Set(['source_file', 'declaration_list']),
  name(n: SyntaxNode): string | undefined {
    if (n.type === 'impl_item') return n.childForFieldName('type')?.text.replace(/<.*$/s, '');
    return defaultName(n);
  },
  fields: rustFields,
  imports(root: SyntaxNode): ImportRow[] {
    const out: ImportRow[] = [];
    for (const n of root.descendantsOfType(['use_declaration', 'mod_item'])) {
      if (n.type === 'use_declaration') {
        const arg = n.childForFieldName('argument')?.text;
        if (arg) out.push({ spec: arg.replace(/\s+as\s+\w+/g, '').replace(/\s+/g, ''), kind: 'import' });
      } else if (!n.childForFieldName('body')) {
        const name = n.childForFieldName('name')?.text;
        if (name) out.push({ spec: `mod:${name}`, kind: 'import' });
      }
    }
    return out;
  },
  uses: {
    types: rustTypes,
    typedReceivers: true,
    selfNames: new Set(['self', 'Self']),
    at(n: SyntaxNode): UseDraft[] | undefined {
      switch (n.type) {
        case 'call_expression':
          return [...callee(n.childForFieldName('function'), n), ...valuesOf(n.childForFieldName('arguments'), VALUE)];
        case 'struct_expression': {
          const t = n.childForFieldName('name');
          if (t?.type === 'type_identifier') return call(t.text, '', n);
          if (t?.type === 'scoped_type_identifier')
            return call(t.childForFieldName('name')?.text, pathText(t.childForFieldName('path')), n);
          return undefined;
        }
        case 'let_declaration':
        case 'field_initializer':
          return valueOf(n.childForFieldName('value'), VALUE);
        case 'assignment_expression':
          return valueOf(n.childForFieldName('right'), VALUE);
        default:
          return undefined;
      }
    },
  },
};
