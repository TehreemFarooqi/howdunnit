import type { AliasRow, ImportRow, SymbolRow } from '../store';
import type { LangSpec, SyntaxNode, UseDraft } from './types';
import { tsTypes } from './receiver-types';
import { call, pathText, valueOf, valuesOf, type ValueShape } from './uses';

const FUNCTION_VALUES = new Set(['arrow_function', 'function_expression', 'function', 'generator_function']);
const unquote = (s: string): string => s.slice(1, -1);
const VALUE: ValueShape = {
  ident: new Set(['identifier']),
  members: { member_expression: { object: 'object', name: 'property' } },
};

/** The call a function expression is: `f` or `obj.f`. */
function callee(f: SyntaxNode | null, at: SyntaxNode): UseDraft[] {
  if (f?.type === 'identifier') return call(f.text, '', at);
  if (f?.type === 'member_expression')
    return call(f.childForFieldName('property')?.text, pathText(f.childForFieldName('object')), at);
  return [];
}

/** TypeScript, TSX and JavaScript share one table; the grammars use the same node names for these. */
export const ecma: LangSpec = {
  defs: {
    function_declaration: 'function',
    generator_function_declaration: 'function',
    class_declaration: 'class',
    abstract_class_declaration: 'class',
    interface_declaration: 'interface',
    type_alias_declaration: 'type',
    enum_declaration: 'enum',
    method_definition: 'method',
    internal_module: 'module',
  },
  containers: new Set(['class', 'module']),
  wrappers: new Set([
    'program',
    'export_statement',
    'ambient_declaration',
    'class_body',
    'expression_statement',
    'statement_block',
  ]),
  extra(n: SyntaxNode, depth: number): SymbolRow[] | undefined {
    if (depth !== 0 || (n.type !== 'lexical_declaration' && n.type !== 'variable_declaration')) return undefined;
    const out: SymbolRow[] = [];
    for (const d of n.namedChildren) {
      if (d.type !== 'variable_declarator') continue;
      const id = d.childForFieldName('name');
      if (!id || id.type !== 'identifier') continue;
      const v = d.childForFieldName('value');
      out.push({
        name: id.text,
        kind: v && FUNCTION_VALUES.has(v.type) ? 'function' : 'const',
        startLine: d.startPosition.row + 1,
        endLine: d.endPosition.row + 1,
        depth: 0,
      });
    }
    return out;
  },
  imports(root: SyntaxNode): ImportRow[] {
    const out: ImportRow[] = [];
    for (const n of root.descendantsOfType(['import_statement', 'export_statement', 'call_expression'])) {
      if (n.type === 'call_expression') {
        const fn = n.childForFieldName('function');
        const arg = n.childForFieldName('arguments')?.namedChildren[0];
        if (fn && (fn.text === 'require' || fn.type === 'import') && arg?.type === 'string')
          out.push({ spec: unquote(arg.text), kind: 'import' });
      } else {
        const src = n.childForFieldName('source');
        if (src?.type === 'string') out.push({ spec: unquote(src.text), kind: 'import' });
      }
    }
    return out;
  },
  aliases(root: SyntaxNode): AliasRow[] {
    const out: AliasRow[] = [];
    for (const n of root.descendantsOfType(['import_statement', 'variable_declarator'])) {
      if (n.type === 'variable_declarator') {
        const id = n.childForFieldName('name');
        const v = n.childForFieldName('value');
        const arg =
          v?.type === 'call_expression' && v.childForFieldName('function')?.text === 'require'
            ? v.childForFieldName('arguments')?.namedChildren[0]
            : undefined;
        if (id?.type === 'identifier' && arg?.type === 'string')
          out.push({ alias: id.text, spec: unquote(arg.text), member: false, name: '' });
        continue;
      }
      const src = n.childForFieldName('source');
      if (src?.type !== 'string') continue;
      const spec = unquote(src.text);
      for (const clause of n.namedChildren.filter((c) => c.type === 'import_clause')) {
        for (const c of clause.namedChildren) {
          if (c.type === 'identifier') out.push({ alias: c.text, spec, member: false, name: '' });
          else if (c.type === 'namespace_import') {
            const id = c.namedChildren.find((x) => x.type === 'identifier');
            if (id) out.push({ alias: id.text, spec, member: false, name: '' });
          } else if (c.type === 'named_imports') {
            for (const s of c.namedChildren.filter((x) => x.type === 'import_specifier')) {
              const name = s.childForFieldName('name')?.text;
              const alias = s.childForFieldName('alias')?.text ?? name;
              if (name && alias) out.push({ alias, spec, member: true, name });
            }
          }
        }
      }
    }
    return out;
  },
  uses: {
    types: tsTypes,
    selfNames: new Set(['this']),
    callableName(n: SyntaxNode): string | undefined {
      if (n.type !== 'variable_declarator') return undefined;
      const id = n.childForFieldName('name');
      const v = n.childForFieldName('value');
      return id?.type === 'identifier' && v && FUNCTION_VALUES.has(v.type) ? id.text : undefined;
    },
    at(n: SyntaxNode): UseDraft[] | undefined {
      switch (n.type) {
        case 'call_expression':
          return [...callee(n.childForFieldName('function'), n), ...valuesOf(n.childForFieldName('arguments'), VALUE)];
        case 'new_expression':
          return [
            ...callee(n.childForFieldName('constructor'), n),
            ...valuesOf(n.childForFieldName('arguments'), VALUE),
          ];
        case 'variable_declarator':
        case 'pair':
          return valueOf(n.childForFieldName('value'), VALUE);
        case 'assignment_expression':
          return valueOf(n.childForFieldName('right'), VALUE);
        case 'shorthand_property_identifier':
          return [{ name: n.text, qualifier: '', kind: 'value', node: n }];
        default:
          return undefined;
      }
    },
  },
};
