import type { ImportRow } from '../store';
import { defaultName } from './walk';
import type { LangSpec, SyntaxNode, UseDraft } from './types';
import { call, pathText, valueOf, valuesOf, type ValueShape } from './uses';

const VALUE: ValueShape = { ident: new Set(['identifier']) };

/** The call a function expression is: `f`, `ns::f`, `x.f`, `x->f`, or one of them with template arguments. */
function callee(f: SyntaxNode | null, at: SyntaxNode): UseDraft[] {
  if (!f) return [];
  if (f.type === 'template_function') return callee(f.childForFieldName('name'), at);
  if (f.type === 'identifier') return call(f.text, '', at);
  if (f.type === 'qualified_identifier') {
    const name = f.childForFieldName('name');
    return call(
      name?.type === 'template_function' ? name.childForFieldName('name')?.text : name?.text,
      pathText(f.childForFieldName('scope')),
      at,
    );
  }
  if (f.type === 'field_expression')
    return call(f.childForFieldName('field')?.text, pathText(f.childForFieldName('argument')), at);
  return [];
}

const DECLARATOR_WRAPPERS = new Set([
  'function_declarator',
  'pointer_declarator',
  'reference_declarator',
  'parenthesized_declarator',
  'array_declarator',
]);

export const cpp: LangSpec = {
  defs: {
    function_definition: 'function',
    class_specifier: 'class',
    struct_specifier: 'struct',
    enum_specifier: 'enum',
    namespace_definition: 'module',
  },
  containers: new Set(['class', 'struct', 'module']),
  // The preproc_* wrappers matter: an include-guarded header or an #if block puts every declaration inside one.
  wrappers: new Set([
    'translation_unit',
    'declaration_list',
    'field_declaration_list',
    'template_declaration',
    'linkage_specification',
    'preproc_ifdef',
    'preproc_if',
    'preproc_else',
    'preproc_elif',
  ]),
  name(n: SyntaxNode): string | undefined {
    if (n.type === 'function_definition') {
      let d = n.childForFieldName('declarator');
      while (d && DECLARATOR_WRAPPERS.has(d.type)) d = d.childForFieldName('declarator');
      return d?.text;
    }
    // A forward declaration or a use of a type (`struct x y;`) has no body and defines nothing.
    if (n.type !== 'namespace_definition' && !n.childForFieldName('body')) return undefined;
    return defaultName(n);
  },
  imports(root: SyntaxNode): ImportRow[] {
    return root
      .descendantsOfType('preproc_include')
      .map((n) => n.childForFieldName('path'))
      .filter((p): p is SyntaxNode => !!p && p.type === 'string_literal')
      .map((p) => ({ spec: p.text.slice(1, -1), kind: 'import' as const }));
  },
  uses: {
    selfNames: new Set(['this']),
    implicitSelf: true,
    owner(_n: SyntaxNode, name: string): string | undefined {
      const i = name.lastIndexOf('::');
      return i > 0 ? name.slice(0, i).split('::').pop() : undefined;
    },
    at(n: SyntaxNode): UseDraft[] | undefined {
      switch (n.type) {
        case 'call_expression':
          return [...callee(n.childForFieldName('function'), n), ...valuesOf(n.childForFieldName('arguments'), VALUE)];
        case 'new_expression': {
          const t = n.childForFieldName('type');
          return [
            ...(t?.type === 'type_identifier' ? call(t.text, '', n) : []),
            ...valuesOf(n.childForFieldName('arguments'), VALUE),
          ];
        }
        case 'declaration': {
          // `Thing t(1);` constructs a Thing.
          const t = n.childForFieldName('type');
          const inits = n.namedChildren.filter(
            (c) => c.type === 'init_declarator' && c.namedChildren.some((x) => x.type === 'argument_list'),
          );
          return t?.type === 'type_identifier' && inits.length > 0 ? call(t.text, '', n) : undefined;
        }
        case 'init_declarator':
          return valueOf(n.childForFieldName('value'), VALUE);
        case 'assignment_expression':
          return valueOf(n.childForFieldName('right'), VALUE);
        default:
          return undefined;
      }
    },
  },
};
