import type { FieldRow } from '../store';
import type { SyntaxNode } from './types';

/**
 * The declared type of each name a function can call a method on: its parameters, its local declarations and, where the
 * grammar writes them next to the function, the fields of its class. A name declared twice with different types has no type
 * (the empty string): the tree here does not know which scope a use is in. Types are written as the code writes them
 * (`Repo`, `target.Item`, `bytes.Buffer`); a type of no named shape (a slice, an array) is a marker that matches no definition.
 */
export class TypeEnv {
  readonly types = new Map<string, string>();
  set(name: string | undefined, type: string): void {
    if (!name) return;
    const prev = this.types.get(name);
    if (prev === undefined) this.types.set(name, type);
    else if (prev !== type) this.types.set(name, '');
  }
}

const MARKER = '[]';

/** A type as text, without generics, references, nullability and smart-pointer wrappers; empty when the text is not one name (a union, a function type). */
export function plainType(raw: string | undefined): string {
  if (!raw) return '';
  let t = raw
    .trim()
    .replace(
      /^(?:&\s*(?:'\w+\s+)?(?:mut\s+)?|\*\s*(?:const|mut)\s+|dyn\s+|impl\s+|readonly\s+|const\s+|final\s+)+/,
      '',
    );
  const wrapped = /^(?:Box|Rc|Arc)\s*<(.+)>$/s.exec(t);
  if (wrapped) return plainType(wrapped[1]);
  if (/[|&(]|=>/.test(t)) return '';
  t = t
    .replace(/<.*$/s, '')
    .replace(/[?!]+$/, '')
    .trim();
  if (/\[|\]/.test(t)) return MARKER;
  return /^[\w$.:]+$/.test(t) ? t : '';
}

/** The type a `new X(...)` expression has, for a declaration without a written type. */
function created(v: SyntaxNode | null | undefined): string {
  if (!v) return '';
  if (v.type === 'object_creation_expression') return plainType(v.childForFieldName('type')?.text);
  if (v.type === 'new_expression') {
    const c = v.childForFieldName('constructor');
    return c?.type === 'identifier' ? c.text : '';
  }
  if (v.type === 'struct_expression') return plainType(v.childForFieldName('name')?.text);
  return '';
}

function ancestor(n: SyntaxNode, types: ReadonlySet<string>): SyntaxNode | undefined {
  for (let p = n.parent; p; p = p.parent) if (types.has(p.type)) return p;
  return undefined;
}

/** Fields first, then the function's own names over them. */
function overlay(fields: TypeEnv, locals: TypeEnv): Map<string, string> {
  const out = new Map(fields.types);
  for (const [k, v] of locals.types) out.set(k, v);
  return out;
}

// ---- Go ----

/** `*target.Item` is `target.Item`, `Svc[T]` is `Svc`; a slice, map, channel or function is a marker. */
export function goType(t: SyntaxNode | null | undefined): string {
  if (!t) return '';
  switch (t.type) {
    case 'type_identifier':
      return t.text;
    case 'qualified_type':
      return `${t.childForFieldName('package')?.text ?? ''}.${t.childForFieldName('name')?.text ?? ''}`;
    case 'pointer_type':
    case 'parenthesized_type':
      return goType(t.namedChildren[0]);
    case 'generic_type':
      return goType(t.childForFieldName('type'));
    default:
      return MARKER;
  }
}

function goComposite(v: SyntaxNode | null | undefined): string {
  const e = v?.type === 'expression_list' && v.namedChildCount === 1 ? v.namedChildren[0] : v;
  if (!e) return '';
  if (e.type === 'unary_expression') return goComposite(e.childForFieldName('operand'));
  return e.type === 'composite_literal' ? goType(e.childForFieldName('type')) : '';
}

/** The names a parameter declaration gives (`a, b string`): the identifiers in its `name` field. */
function goNames(n: SyntaxNode): string[] {
  const out: string[] = [];
  for (let i = 0; i < n.childCount; i++) {
    const c = n.child(i);
    if (c && (c.type === 'identifier' || c.type === 'field_identifier') && n.fieldNameForChild(i) === 'name')
      out.push(c.text);
  }
  return out;
}

export function goTypes(fn: SyntaxNode): Map<string, string> {
  const env = new TypeEnv();
  for (const n of fn.descendantsOfType([
    'parameter_declaration',
    'variadic_parameter_declaration',
    'var_spec',
    'short_var_declaration',
  ])) {
    if (n.type === 'short_var_declaration') {
      const left = n.childForFieldName('left')?.namedChildren ?? [];
      const single = left.length === 1 && n.childForFieldName('right')?.namedChildCount === 1;
      for (const l of left)
        if (l.type === 'identifier') env.set(l.text, single ? goComposite(n.childForFieldName('right')) : '');
      continue;
    }
    const type =
      n.type === 'var_spec' && !n.childForFieldName('type')
        ? goComposite(n.childForFieldName('value'))
        : goType(n.childForFieldName('type'));
    for (const name of goNames(n)) env.set(name, type);
  }
  const recv = fn.childForFieldName('receiver')?.namedChildren[0];
  if (recv) for (const name of goNames(recv)) env.set(name, goType(recv.childForFieldName('type')));
  return env.types;
}

// ---- Java and C# ----

const JAVA_CLASSES = new Set(['class_declaration', 'record_declaration', 'enum_declaration', 'interface_declaration']);
const CS_CLASSES = new Set(['class_declaration', 'record_declaration', 'struct_declaration', 'interface_declaration']);

function addFields(env: TypeEnv, name: string | undefined, type: string): void {
  if (!name) return;
  env.set(name, type);
  env.set(`this.${name}`, type);
}

export function javaTypes(fn: SyntaxNode): Map<string, string> {
  const fields = new TypeEnv();
  const cls = ancestor(fn, JAVA_CLASSES);
  for (const f of cls?.childForFieldName('body')?.namedChildren ?? []) {
    if (f.type !== 'field_declaration') continue;
    const t = plainType(f.childForFieldName('type')?.text);
    for (const d of f.namedChildren.filter((c) => c.type === 'variable_declarator'))
      addFields(fields, d.childForFieldName('name')?.text, t);
  }
  const locals = new TypeEnv();
  for (const n of fn.descendantsOfType([
    'formal_parameter',
    'local_variable_declaration',
    'enhanced_for_statement',
    'catch_formal_parameter',
  ])) {
    if (n.type === 'local_variable_declaration') {
      const written = plainType(n.childForFieldName('type')?.text);
      for (const d of n.namedChildren.filter((c) => c.type === 'variable_declarator'))
        locals.set(
          d.childForFieldName('name')?.text,
          written === 'var' ? created(d.childForFieldName('value')) : written,
        );
    } else {
      const t = plainType(n.childForFieldName('type')?.text);
      locals.set(n.childForFieldName('name')?.text, t === 'var' ? '' : t);
    }
  }
  return overlay(fields, locals);
}

export function csharpTypes(fn: SyntaxNode): Map<string, string> {
  const fields = new TypeEnv();
  const cls = ancestor(fn, CS_CLASSES);
  for (const f of cls?.childForFieldName('body')?.namedChildren ?? []) {
    if (f.type !== 'field_declaration') continue;
    const decl = f.namedChildren.find((c) => c.type === 'variable_declaration');
    const t = plainType(decl?.childForFieldName('type')?.text);
    for (const d of decl?.namedChildren.filter((c) => c.type === 'variable_declarator') ?? [])
      addFields(fields, d.childForFieldName('name')?.text, t);
  }
  const locals = new TypeEnv();
  for (const n of fn.descendantsOfType(['parameter', 'variable_declaration', 'foreach_statement'])) {
    if (n.type === 'variable_declaration') {
      const written = plainType(n.childForFieldName('type')?.text);
      for (const d of n.namedChildren.filter((c) => c.type === 'variable_declarator')) {
        const init = d.namedChildren.find((c) => c.type === 'object_creation_expression');
        locals.set(d.childForFieldName('name')?.text, written === 'var' ? created(init) : written);
      }
    } else if (n.type === 'foreach_statement') {
      const t = plainType(n.childForFieldName('type')?.text);
      locals.set(n.childForFieldName('left')?.text, t === 'var' ? '' : t);
    } else locals.set(n.childForFieldName('name')?.text, plainType(n.childForFieldName('type')?.text));
  }
  return overlay(fields, locals);
}

// ---- Rust ----

/** `Foo::new(..)` is taken as a `Foo`, `Foo { .. }` too; any other value has no known type. */
function createdRust(v: SyntaxNode | null | undefined): string {
  if (!v) return '';
  if (v.type === 'struct_expression') return created(v);
  if (v.type === 'call_expression') {
    const f = v.childForFieldName('function');
    if (f?.type === 'scoped_identifier' && f.childForFieldName('name')?.text === 'new')
      return plainType(f.childForFieldName('path')?.text);
  }
  return '';
}

export function rustTypes(fn: SyntaxNode): Map<string, string> {
  const env = new TypeEnv();
  for (const n of fn.descendantsOfType(['parameter', 'let_declaration'])) {
    const p = n.childForFieldName('pattern');
    if (p?.type !== 'identifier') continue;
    const t = n.childForFieldName('type');
    env.set(
      p.text,
      t ? plainType(t.text) : n.type === 'let_declaration' ? createdRust(n.childForFieldName('value')) : '',
    );
  }
  return env.types;
}

// ---- TypeScript ----

const TS_CLASSES = new Set(['class_declaration', 'abstract_class_declaration', 'class']);

const annotation = (n: SyntaxNode | null | undefined): string => {
  const a = n?.childForFieldName('type');
  return a ? plainType(a.type === 'type_annotation' ? a.namedChildren[0]?.text : a.text) : '';
};

export function tsTypes(fn: SyntaxNode): Map<string, string> {
  const fields = new TypeEnv();
  const cls = ancestor(fn, TS_CLASSES);
  for (const m of cls?.childForFieldName('body')?.namedChildren ?? []) {
    if (m.type === 'public_field_definition') {
      const name = m.childForFieldName('name')?.text;
      if (name) fields.set(`this.${name}`, annotation(m));
    } else if (m.type === 'method_definition' && m.childForFieldName('name')?.text === 'constructor') {
      for (const p of m.childForFieldName('parameters')?.namedChildren ?? []) {
        if (
          !p.namedChildren.some((c) => c.type === 'accessibility_modifier') &&
          !p.children.some((c) => c.type === 'readonly')
        )
          continue;
        const name = p.childForFieldName('pattern')?.text;
        if (name) fields.set(`this.${name}`, annotation(p));
      }
    }
  }
  const locals = new TypeEnv();
  for (const n of fn.descendantsOfType(['required_parameter', 'optional_parameter', 'variable_declarator'])) {
    const id = n.type === 'variable_declarator' ? n.childForFieldName('name') : n.childForFieldName('pattern');
    if (id?.type !== 'identifier') continue;
    const written = annotation(n);
    locals.set(id.text, written || (n.type === 'variable_declarator' ? created(n.childForFieldName('value')) : ''));
  }
  return overlay(fields, locals);
}

// ---- Struct fields (a method of the struct may be in another file) ----

/** The fields of every Go struct declared in a file. An embedded field has no name and is left out. */
export function goFields(root: SyntaxNode): FieldRow[] {
  const out: FieldRow[] = [];
  for (const spec of root.descendantsOfType('type_spec')) {
    const owner = spec.childForFieldName('name')?.text;
    const body = spec.childForFieldName('type');
    if (!owner || body?.type !== 'struct_type') continue;
    for (const f of body.descendantsOfType('field_declaration')) {
      const type = goType(f.childForFieldName('type'));
      for (const name of goNames(f)) out.push({ owner, name, type });
    }
  }
  return out;
}

/** The fields of every Rust struct declared in a file. */
export function rustFields(root: SyntaxNode): FieldRow[] {
  const out: FieldRow[] = [];
  for (const s of root.descendantsOfType('struct_item')) {
    const owner = s.childForFieldName('name')?.text;
    if (!owner) continue;
    for (const f of s.descendantsOfType('field_declaration')) {
      const name = f.childForFieldName('name')?.text;
      if (name) out.push({ owner, name, type: plainType(f.childForFieldName('type')?.text) });
    }
  }
  return out;
}
