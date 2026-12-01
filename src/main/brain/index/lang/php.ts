import type { ImportRow } from '../store';
import type { LangSpec, SyntaxNode, UseDraft } from './types';
import { call, lastPart, pathText, valueOf, valuesOf, type ValueShape } from './uses';

const VALUE: ValueShape = { ident: new Set(['name']) };

const INCLUDES = ['include_expression', 'include_once_expression', 'require_expression', 'require_once_expression'];
const GROUP_USE = /^use\s+(?:function\s+|const\s+)?\\?([\w\\]+?)\\?\s*\\\{([^}]*)\}/;

export const php: LangSpec = {
  defs: {
    function_definition: 'function',
    class_declaration: 'class',
    interface_declaration: 'interface',
    trait_declaration: 'trait',
    enum_declaration: 'enum',
    method_declaration: 'method',
    namespace_definition: 'module',
  },
  containers: new Set(['class', 'interface', 'trait', 'enum', 'module']),
  wrappers: new Set(['program', 'declaration_list', 'compound_statement']),
  imports(root: SyntaxNode): ImportRow[] {
    const out: ImportRow[] = [];
    for (const d of root.descendantsOfType('namespace_use_declaration')) {
      // The grammar does not parse a group use (`use Foo\{A, B};`) cleanly, so it is read from the text.
      const group = GROUP_USE.exec(d.text);
      if (group) {
        for (const item of group[2].split(',')) {
          const name = item
            .trim()
            .replace(/^(?:function|const)\s+/i, '')
            .replace(/\s+as\s+\w+$/i, '');
          if (name) out.push({ spec: `${group[1]}\\${name}`, kind: 'import' });
        }
        continue;
      }
      for (const n of d.descendantsOfType('namespace_use_clause')) {
        const name = n.namedChildren.find((c) => c.type === 'qualified_name' || c.type === 'name')?.text;
        if (name) out.push({ spec: name.replace(/^\\/, ''), kind: 'import' });
      }
    }
    for (const n of root.descendantsOfType(INCLUDES)) {
      let arg = n.namedChildren[0];
      while (arg?.type === 'parenthesized_expression') arg = arg.namedChildren[0];
      // `__DIR__ . '/x.php'`: the literal at the end of a concatenation is the path.
      if (arg?.type === 'binary_expression') arg = arg.namedChildren[arg.namedChildren.length - 1];
      if (arg && (arg.type === 'string' || arg.type === 'encapsed_string'))
        out.push({ spec: arg.text.slice(1, -1), kind: 'import' });
    }
    return out;
  },
  uses: {
    selfNames: new Set(['$this', 'self', 'static']),
    at(n: SyntaxNode): UseDraft[] | undefined {
      switch (n.type) {
        case 'function_call_expression': {
          const f = n.childForFieldName('function');
          return [
            ...(f?.type === 'name' || f?.type === 'qualified_name' ? call(lastPart(f.text), '', n) : []),
            ...valuesOf(n.childForFieldName('arguments'), VALUE),
          ];
        }
        case 'member_call_expression':
        case 'nullsafe_member_call_expression':
          return [
            ...call(n.childForFieldName('name')?.text, pathText(n.childForFieldName('object')), n),
            ...valuesOf(n.childForFieldName('arguments'), VALUE),
          ];
        case 'scoped_call_expression':
          return [
            ...call(n.childForFieldName('name')?.text, pathText(n.childForFieldName('scope')), n),
            ...valuesOf(n.childForFieldName('arguments'), VALUE),
          ];
        case 'object_creation_expression': {
          const t = n.namedChildren.find((c) => c.type === 'name' || c.type === 'qualified_name');
          return [
            ...call(t ? lastPart(t.text) : undefined, '', n),
            ...valuesOf(
              n.namedChildren.find((c) => c.type === 'arguments'),
              VALUE,
            ),
          ];
        }
        case 'assignment_expression':
          return valueOf(n.childForFieldName('right'), VALUE);
        default:
          return undefined;
      }
    },
  },
};
