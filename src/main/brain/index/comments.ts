import type { SyntaxNode } from './lang/types';
import type { CommentRange } from './store/types';

// Where the comments of a parsed file are: the exact span of every comment node, found by the file's own grammar while the
// folder is read, and stored with the file (table `comment_ranges`). The tools that show code to the writers of the notes
// blank exactly these spans. A span is never guessed from the text: a line that merely starts
// with `#` or `//` inside a string, a Rust or PHP attribute and a URL are not comments to a parser, so they are never blanked.

/**
 * The most spans kept for one file. A file with more comments than this keeps none and is shown as it is: a partial list
 * would hide some comments and not others, and the writers of the notes would be told nothing of it.
 */
export const MAX_COMMENT_RANGES = 5000;

// How the shipped grammars name a comment: `comment` (typescript, tsx, javascript, python, go, c-sharp, cpp, ruby, php) and
// `line_comment` / `block_comment` (rust, java). A comment's own children (a doc-comment body) are inside its span.
const COMMENT_TYPES = ['comment', 'line_comment', 'block_comment'];

const spanOf = (n: SyntaxNode): CommentRange => ({
  startRow: n.startPosition.row,
  startCol: n.startPosition.column,
  endRow: n.endPosition.row,
  endCol: n.endPosition.column,
});

/**
 * A Python documentation string: the string that is the whole first statement of a module, a class or a function. It
 * describes the code and is read as a comment; any other string, in any position, is data and is not touched.
 */
export function docstringSpans(root: SyntaxNode): CommentRange[] {
  const out: CommentRange[] = [];
  const firstString = (block: SyntaxNode | null): void => {
    if (!block) return;
    const first = block.namedChildren.find((c) => c.type !== 'comment');
    if (first?.type !== 'expression_statement' || first.namedChildCount !== 1) return;
    const s = first.namedChildren[0];
    if (s.type === 'string' || s.type === 'concatenated_string') out.push(spanOf(s));
  };
  firstString(root);
  for (const d of root.descendantsOfType(['class_definition', 'function_definition']))
    firstString(d.childForFieldName('body'));
  return out;
}

/**
 * The families of comment that a tool reads, each tested against the comment's text after its marker and the spaces that
 * follow it. Such a comment is part of how the code builds, generates or is checked, so a writer is shown it; every other
 * comment is blanked, because it can be out of date. A word in the middle of a sentence never counts: a form must open the
 * comment, and a word that only starts like a directive (a sentence about a linter) is not one, so each form names what follows.
 */
export const TOOL_DIRECTIVE_FORMS: ReadonlyArray<RegExp> = [
  // Go reads `go:build` (which files are part of a build), `go:generate`, `go:embed` and `go:linkname` and acts on them.
  /^go:/,
  // Code generators read markers such as `+kubebuilder:...`, `+genclient` and `+k8s:...`, and they decide what is generated.
  /^\+[A-Za-z]/,
  // TypeScript's compiler reads `@ts-ignore`, `@ts-expect-error`, `@ts-check` and `@ts-nocheck`; Flow reads `@flow`.
  /^@ts-/,
  /^@flow\b/,
  // A triple-slash reference tells the TypeScript compiler which declaration file or library the file needs.
  /^<reference\s/,
  // Linters and formatters read these to switch a check on or off, or to configure a rule, for the lines near them.
  /^eslint(?:-(?:disable|enable|env)(?:-next-line|-line)?\b|\s+(?:globals?|exported|env)\b|\s+[\w@/-]+\s*:)/,
  /^tslint:/,
  /^biome-ignore\b/,
  /^prettier-ignore/,
  /^fmt:\s*(?:off|on|skip)\b/,
  /^isort:/,
  /^flake8:/,
  /^rubocop:/,
  /^nolint/i,
  /^noqa/i,
  /^pylint:/,
  /^swiftlint:/,
  // Coverage tools read these to leave code out of a coverage count.
  /^istanbul\s+(?:ignore|\w+:)/,
  /^c8\s+ignore\b/,
  // Type checkers read `type: ignore` and, in older Python, a type written as a comment (a name, a subscript or a call signature that ends the comment).
  /^type:\s*ignore\b/,
  /^type:\s*[\w.[\]"']+(?:\s*,\s*[\w.[\]"']+)*\s*$/,
  /^type:\s*\([^)]*\)\s*->\s*[\w.[\], "']+$/,
  /^pyright:/,
  /^mypy:/,
  // A pragma changes how a compiler treats the code that follows.
  /^#?pragma\b/,
  // The Python interpreter and editors read the encoding named in a coding line (PEP 263), with or without the `-*-` marks, and a modeline.
  /^-\*-/,
  /^coding[:=]/,
  /^vim?:/,
];

/** The opening mark of a comment (line, doc, block or HTML-style) and the spaces after it. */
const COMMENT_MARK = /^\s*(?:\/\/+|\/\*+|#+|--|<!--|\*+)?\s*/;

/** A kept directive is one line of at most this many characters: a longer one is prose that happens to open like a directive. */
export const MAX_DIRECTIVE_CHARS = 200;

/**
 * Whether a comment's first line is a directive that a tool reads and so is kept for the writers. `atFileStart` says the comment
 * begins on the first line of the file, the only place a shebang line, which the operating system reads, counts.
 */
export function isToolDirective(text: string, atFileStart: boolean): boolean {
  if (text.length > MAX_DIRECTIVE_CHARS) return false;
  if (atFileStart && text.startsWith('#!')) return true;
  const body = text.replace(COMMENT_MARK, '');
  return TOOL_DIRECTIVE_FORMS.some((form) => form.test(body));
}

/** The comment spans of a parsed file in source order, or null when there are more than MAX_COMMENT_RANGES. */
export function commentRanges(root: SyntaxNode, extra?: (root: SyntaxNode) => CommentRange[]): CommentRange[] | null {
  const spans = root.descendantsOfType(COMMENT_TYPES).map(spanOf);
  if (extra) spans.push(...extra(root));
  if (spans.length > MAX_COMMENT_RANGES) return null;
  return spans.sort((a, b) => a.startRow - b.startRow || a.startCol - b.startCol);
}

// ── Languages the app ships no grammar for ───────────────────────────────────────────────────────────────────────────────
// SQL, Swift, Kotlin and a few more are indexed without a parse, so nothing above finds their comments. For these a scan
// that knows the language's strings finds them: a comment mark inside a string is not a comment, and a scan that ends inside
// an unclosed string or block comment has lost its place, so it reports nothing and the file is shown as it is. Only
// languages whose strings and comments this scan can follow are listed; any other file is still shown as it is.

interface StringForm {
  open: string;
  close: string;
  /** A backslash takes the next character with it. */
  backslash: boolean;
  /** The closing mark written twice is one character of the string (SQL). */
  doubled: boolean;
  /** May run over line ends; a string that may not and meets one means the scan has lost its place. */
  multiline: boolean;
}

interface ScanRules {
  line: string;
  nestedBlocks: boolean;
  strings: StringForm[];
  /** SQL: the string after the word COMMENT (a column's or a table's description) is a comment in all but name. */
  commentClause: boolean;
}

const str = (open: string, o: Partial<StringForm> = {}): StringForm => ({
  open,
  close: open,
  backslash: true,
  doubled: false,
  multiline: false,
  ...o,
});

const C_LIKE: ScanRules = {
  line: '//',
  nestedBlocks: true,
  strings: [str('"""', { multiline: true }), str("'''", { multiline: true }), str('"'), str("'")],
  commentClause: false,
};

const SQL: ScanRules = {
  line: '--',
  nestedBlocks: false,
  strings: [
    str("'", { doubled: true, multiline: true }),
    str('"', { doubled: true, multiline: true }),
    str('`', { backslash: false, multiline: true }),
  ],
  commentClause: true,
};

function scanRulesFor(rel: string): ScanRules | undefined {
  if (/\.sql$/i.test(rel)) return SQL;
  if (/\.(swift|kt|kts|scala|dart|groovy|gradle)$/i.test(rel)) return C_LIKE;
  return undefined;
}

/**
 * The comment spans of a file in a language without a grammar, in source order: an empty list when the language is not one
 * this scan follows or when the scan lost its place, null when there are more than MAX_COMMENT_RANGES.
 */
export function scannedCommentRanges(rel: string, text: string): CommentRange[] | null {
  const rules = scanRulesFor(rel);
  if (!rules) return [];
  const out: CommentRange[] = [];
  let row = 0;
  let col = 0;
  let i = 0;
  // The string that follows the word COMMENT is waited for until a comma, a semicolon or a bracket says the clause is over.
  let clausePending = false;
  const step = (n: number): void => {
    for (let k = 0; k < n; k++) {
      if (text[i] === '\n') {
        row += 1;
        col = 0;
      } else col += 1;
      i += 1;
    }
  };
  const at = (s: string): boolean => text.startsWith(s, i);

  while (i < text.length) {
    if (at(rules.line)) {
      const startRow = row;
      const startCol = col;
      while (i < text.length && text[i] !== '\n' && text[i] !== '\r') step(1);
      out.push({ startRow, startCol, endRow: row, endCol: col });
      continue;
    }
    if (at('/*')) {
      const startRow = row;
      const startCol = col;
      let depth = 1;
      step(2);
      while (i < text.length && depth > 0) {
        if (rules.nestedBlocks && at('/*')) {
          depth += 1;
          step(2);
        } else if (at('*/')) {
          depth -= 1;
          step(2);
        } else step(1);
      }
      if (depth > 0) return [];
      out.push({ startRow, startCol, endRow: row, endCol: col });
      continue;
    }
    const form = rules.strings.find((f) => at(f.open));
    if (form) {
      step(form.open.length);
      const startRow = row;
      const startCol = col;
      let closed = false;
      while (i < text.length) {
        if (form.backslash && text[i] === '\\') {
          step(Math.min(2, text.length - i));
        } else if (at(form.close)) {
          if (form.doubled && text.startsWith(form.close, i + form.close.length)) {
            step(form.close.length * 2);
            continue;
          }
          closed = true;
          break;
        } else if (!form.multiline && (text[i] === '\n' || text[i] === '\r')) {
          return [];
        } else step(1);
      }
      if (!closed) return [];
      if (clausePending && form.open === "'") out.push({ startRow, startCol, endRow: row, endCol: col });
      clausePending = false;
      step(form.close.length);
      continue;
    }
    if (rules.commentClause) {
      const ch = text[i];
      if (/[A-Za-z_]/.test(ch)) {
        let j = i;
        while (j < text.length && /[A-Za-z0-9_$]/.test(text[j])) j += 1;
        if (text.slice(i, j).toUpperCase() === 'COMMENT') clausePending = true;
        step(j - i);
        continue;
      }
      if (ch === ',' || ch === ';' || ch === '(' || ch === ')') clausePending = false;
    }
    step(1);
  }
  if (out.length > MAX_COMMENT_RANGES) return null;
  return out;
}
