import { z } from 'zod';
import type { CallEdgeRow, FileIndexRow, Store } from '../index/store';
import { toFtsQuery } from '../retrieve/query';
import { chunkAsShown, commentFreeReader, numberedLines } from './comment-free';
import { isTestPath } from '../model/paths';
import { clean } from '../model/text';

// The read tools the notes writer may call. They read only the project index: the file table (relative paths, line
// counts, symbols) and the stored, already-redacted chunks. They never open a file, so a file the indexer skipped
// (.env, secrets.*, keys) is unreachable here. Every path the model gives is looked up exactly in the file table.

const MAX_RESULT_CHARS = 12_000;
const MAX_READ_LINES = 200;
const MAX_LIST_ENTRIES = 300;
const MAX_HITS = 10;
const SNIPPET_CHARS = 160;
/** Calls one build may make before the tools answer only that the budget is used. */
export const DEFAULT_TOOL_CALLS = 400;

const NOT_INDEXED = 'No indexed file at that path. Use list_tree to see the indexed files.';
const OVER_BUDGET = 'The tool budget for this build is used up. Submit the notes you have.';

const pathText = z.string().min(1).max(300);

const listTreeInput = z.object({ dir: z.string().max(300).optional() });
const readRangeInput = z
  .object({
    path: pathText,
    start: z.number().int().min(1).max(10_000_000),
    end: z.number().int().min(1).max(10_000_000),
  })
  .refine((v) => v.end >= v.start, 'end must not be before start');
const searchInput = z.object({
  query: z.string().min(1).max(300),
  limit: z.number().int().min(1).max(MAX_HITS).optional(),
});
const findSymbolInput = z.object({ name: z.string().min(1).max(120) });
const callInput = z.object({ name: z.string().min(1).max(120), file: pathText.optional() });
/** The most definitions of one name that `callers` and `callees` answer for, and the most edges or hits listed for each. */
const MAX_DEFINITIONS = 5;
const MAX_EDGES = 40;
const MAX_BODY_LINES = 80;
/** The most symbols of near-equal spelling looked at to find the ones spelt exactly as asked. */
const NEAR_MATCHES = 5000;
/** A name, path or line from the index with control characters and runs of space made one space, so it cannot break a result into lines. */
const plain = (s: string): string => clean(s);
/** What a call edge can point at. */
const CALL_KINDS = new Set(['function', 'method', 'class', 'struct', 'type', 'macro']);

/** Structurally the same as services/llm/ai-sdk's AgentTool (brain/ may not import services/). */
export interface AgentTool<I> {
  description: string;
  inputSchema: z.ZodType<I>;
  execute: (input: I, ctx: { signal: AbortSignal | undefined }) => string;
}

export interface UnderstandTools {
  tools: {
    list_tree: AgentTool<z.infer<typeof listTreeInput>>;
    read_range: AgentTool<z.infer<typeof readRangeInput>>;
    search: AgentTool<z.infer<typeof searchInput>>;
    find_symbol: AgentTool<z.infer<typeof findSymbolInput>>;
    callers: AgentTool<z.infer<typeof callInput>>;
    callees: AgentTool<z.infer<typeof callInput>>;
  };
  /** How many calls the tools have been given, refused ones included. */
  calls(): number;
}

const clip = (s: string): string =>
  s.length <= MAX_RESULT_CHARS
    ? s
    : `${s.slice(0, MAX_RESULT_CHARS - 40)}\n... (result cut at ${MAX_RESULT_CHARS} characters)`;

/** The path as the file table writes it: forward slashes, no leading "./". Nothing else is changed, so a lookup stays exact. */
function normalize(p: string): string {
  return p.replace(/\\/g, '/').replace(/^(\.\/)+/, '');
}

export function understandTools(store: Store, opts: { maxCalls?: number } = {}): UnderstandTools {
  const maxCalls = opts.maxCalls ?? DEFAULT_TOOL_CALLS;
  let calls = 0;
  let rows: FileIndexRow[] | undefined;
  let byRel: Map<string, FileIndexRow> | undefined;
  const files = (): FileIndexRow[] => (rows ??= store.fileTable.fileIndexRows());
  // What a writer is shown has its comments blanked (comment-free.ts); the index is not changed.
  const reader = commentFreeReader(store);
  const lookup = (rel: string): FileIndexRow | undefined =>
    (byRel ??= new Map(files().map((r) => [r.rel, r]))).get(normalize(rel));

  const guarded =
    <I>(fn: (input: I) => string): AgentTool<I>['execute'] =>
    (input) => {
      calls += 1;
      if (calls > maxCalls) return OVER_BUDGET;
      return clip(fn(input));
    };

  const listTree = guarded((input: z.infer<typeof listTreeInput>) => {
    const dir = normalize(input.dir ?? '').replace(/\/+$/, '');
    const prefix = dir === '' || dir === '.' ? '' : `${dir}/`;
    const dirs = new Map<string, number>();
    const here: FileIndexRow[] = [];
    for (const r of files()) {
      if (!r.rel.startsWith(prefix)) continue;
      const rest = r.rel.slice(prefix.length);
      const slash = rest.indexOf('/');
      if (slash < 0) here.push(r);
      else dirs.set(rest.slice(0, slash), (dirs.get(rest.slice(0, slash)) ?? 0) + 1);
    }
    const out = [...dirs].sort(([a], [b]) => a.localeCompare(b)).map(([d, n]) => `${d}/ (${n} files)`);
    for (const r of here) out.push(`${r.rel.slice(prefix.length)} (${r.lines} lines${r.lang ? `, ${r.lang}` : ''})`);
    if (out.length === 0) return '(nothing indexed here)';
    const shown = out.slice(0, MAX_LIST_ENTRIES);
    return shown.join('\n') + (out.length > shown.length ? `\n... and ${out.length - shown.length} more` : '');
  });

  const readRange = guarded((input: z.infer<typeof readRangeInput>) => {
    const row = lookup(input.path);
    if (!row) return NOT_INDEXED;
    const start = input.start;
    const capped = input.end - start + 1 > MAX_READ_LINES;
    const end = Math.min(input.end, start + MAX_READ_LINES - 1, row.lines);
    if (start > row.lines) return `${row.rel} has ${row.lines} lines.`;
    const out = numberedLines(reader, row, start, end);
    const head = `${row.rel} lines ${start}-${end} of ${row.lines}${capped ? ` (capped at ${MAX_READ_LINES} lines per call)` : ''}`;
    return out.length ? `${head}\n${out.join('\n')}` : `${head}\n(no stored text for these lines)`;
  });

  const search = guarded((input: z.infer<typeof searchInput>) => {
    const match = toFtsQuery(input.query);
    if (!match) return 'No usable words in that query.';
    const limit = input.limit ?? 8;
    const out: string[] = [];
    // Rows from files outside the file table (history, commits) are skipped: only indexed project files are shown.
    for (const h of store.docs.search(match, limit * 3, ['code'])) {
      const row = store.fileTable.fileIndexRow(h.source);
      if (!row) continue;
      const at = /^L(\d+)-/.exec(h.locator);
      const text = at ? chunkAsShown(h.text, Number(at[1]), reader.lines(row), reader.held(row)) : h.text;
      const body = text.split('\n').slice(1).join(' ').replace(/\s+/g, ' ').trim();
      out.push(`${row.rel} ${h.locator}: ${body.slice(0, SNIPPET_CHARS)}`);
      if (out.length === limit) break;
    }
    return out.length ? out.join('\n') : 'No matches.';
  });

  const findSymbol = guarded((input: z.infer<typeof findSymbolInput>) => {
    const norm = input.name.toLowerCase().replace(/[_$]/g, '');
    const out: string[] = [];
    for (const s of store.symbols.symbolsByNorm(norm, 20)) {
      const row = store.fileTable.fileIndexRowById(s.fileId);
      if (row) out.push(`${row.rel}:${s.startLine}-${s.endLine} ${s.name}`);
    }
    return out.length ? out.join('\n') : 'No symbol with that name.';
  });

  type Definition = { id: number; row: FileIndexRow; name: string; startLine: number; endLine: number };

  /** The definitions a name matches (spelt exactly when any is), as symbols a call can point at, narrowed to one file when given. One query finds them; a file's row is read only for those that are shown. */
  const definitions = (input: z.infer<typeof callInput>): { shown: Definition[]; total: number } => {
    const only = input.file ? lookup(input.file)?.id : undefined;
    const matched = store.symbols
      .symbolRefsNamed(input.name, input.name.toLowerCase().replace(/[_$]/g, ''), NEAR_MATCHES)
      .filter((h) => CALL_KINDS.has(h.kind) && (!input.file || h.fileId === only));
    const shown: Definition[] = [];
    for (const h of matched.slice(0, MAX_DEFINITIONS)) {
      const row = store.fileTable.fileIndexRowById(h.fileId);
      if (row) shown.push({ id: h.id, row, name: h.name, startLine: h.startLine, endLine: h.endLine });
    }
    return { shown, total: matched.length };
  };

  const edgeText = (e: CallEdgeRow, end: 'caller' | 'callee'): string => {
    const tier = e.tier === 'ambiguous' ? `ambiguous${e.scan ? ' (name match only)' : ''}` : e.tier;
    const how = e.kind === 'value' ? 'passed or stored as a value' : 'call';
    const [srcRel, srcName, dstRel, dstName] = [plain(e.srcRel), plain(e.srcName), plain(e.dstRel), plain(e.dstName)];
    return end === 'caller'
      ? `${srcRel}:${e.line} in ${srcName} (${srcRel}:${e.srcLine}), ${tier}, ${how}${isTestPath(e.srcRel) ? ', test file' : ''}`
      : `${dstName} (${dstRel}:${e.dstLine}), ${tier}, ${how} at line ${e.line}${isTestPath(e.dstRel) ? ', test file' : ''}`;
  };
  const listEdges = (edges: CallEdgeRow[], end: 'caller' | 'callee'): string[] => {
    const isTest = (e: CallEdgeRow): boolean => isTestPath(end === 'caller' ? e.srcRel : e.dstRel);
    // Test files last: a reader looking for what runs wants the code first.
    const sorted = [...edges.filter((e) => !isTest(e)), ...edges.filter(isTest)];
    const out = sorted.slice(0, MAX_EDGES).map((e) => `- ${edgeText(e, end)}`);
    if (sorted.length > MAX_EDGES) out.push(`... and ${sorted.length - MAX_EDGES} more`);
    return out;
  };

  /** Where the index does not read calls (a language read by pattern only) the stored code is searched for the name instead. */
  const unparsed = (row: FileIndexRow): boolean => row.method !== 'tree-sitter';

  /** The lines of the files of the same language that hold the name as a whole word, outside comments, the definition's own line left out. */
  const nameSearch = (
    d: Definition,
    scans: Map<string, Array<{ row: FileIndexRow; line: number; text: string }>>,
  ): string => {
    // The files of one language are read once per tool call, whatever the number of definitions; the definition's own line is left out below.
    let found = scans.get(d.row.lang);
    if (!found) {
      found = [];
      scans.set(d.row.lang, found);
      const escaped = d.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const word = new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_$])`);
      for (const row of files()) {
        if (row.lang !== d.row.lang || row.role !== 'code') continue;
        const lines = reader.lines(row);
        const held = reader.held(row);
        for (let i = 0; i < lines.length; i++)
          if (held[i] && word.test(lines[i])) found.push({ row, line: i + 1, text: lines[i] });
      }
    }
    const hits: string[] = [];
    let inTests = 0;
    let more = 0;
    for (const f of found) {
      if (f.row.id === d.row.id && f.line === d.startLine) continue;
      if (isTestPath(f.row.rel)) inTests += 1;
      else if (hits.length < MAX_EDGES)
        hits.push(`- ${plain(f.row.rel)}:${f.line}: ${plain(f.text).slice(0, SNIPPET_CHARS)}`);
      else more += 1;
    }
    if (more > 0) hits.push(`... and ${more} more lines`);
    if (inTests > 0) hits.push(`... and ${inTests} more lines in test files`);
    return hits.length > 0 ? hits.join('\n') : 'No line uses that name.';
  };

  /** Where a definition is: its lines when the parse gave them, else the line it starts on. */
  const where = (d: Definition): string =>
    unparsed(d.row) ? `${plain(d.row.rel)}:${d.startLine}` : `${plain(d.row.rel)}:${d.startLine}-${d.endLine}`;
  const NO_DEFINITION =
    'No function, method or type with that name is indexed. Use find_symbol or search to look for it.';
  const moreDefinitions = (n: number): string =>
    `... and ${n - MAX_DEFINITIONS} more definitions with that name; pass \`file\` to pick one.`;

  const callers = guarded((input: z.infer<typeof callInput>) => {
    const { shown, total } = definitions(input);
    if (total === 0) return NO_DEFINITION;
    const scans = new Map<string, Array<{ row: FileIndexRow; line: number; text: string }>>();
    const parts = shown.map((d) => {
      const head = `Callers of ${plain(d.name)} (${where(d)}):`;
      if (unparsed(d.row)) {
        return `${head}\nThe index does not read calls in ${d.row.lang || 'this'} files, so this is a search of the stored code for the name, not a list of calls. A line may use the name for something else.\n${nameSearch(d, scans)}`;
      }
      const list = listEdges(store.calls.callsTo(d.id), 'caller');
      return `${head}\n${list.length > 0 ? list.join('\n') : 'None found in the project. Something outside the code the index reads, such as a framework, may still call it.'}`;
    });
    if (total > MAX_DEFINITIONS) parts.push(moreDefinitions(total));
    return parts.join('\n\n');
  });

  const callees = guarded((input: z.infer<typeof callInput>) => {
    const { shown, total } = definitions(input);
    if (total === 0) return NO_DEFINITION;
    const parts = shown.map((d) => {
      const head = `${plain(d.name)} (${where(d)}) calls:`;
      if (unparsed(d.row)) {
        // A file read by pattern gives only where a function starts: its code runs to the line before the next definition.
        const next =
          store.symbols.symbolRefsOfFile(d.row.id).find((s) => s.startLine > d.startLine)?.startLine ?? d.row.lines + 1;
        const end = Math.min(next - 1, d.startLine + MAX_BODY_LINES - 1);
        const body = numberedLines(reader, d.row, d.startLine, end).join('\n');
        return `${head}\nThe index does not read calls in ${d.row.lang || 'this'} files, so here is the function's code (lines ${d.startLine}-${end}); read what it calls from it.\n${body}`;
      }
      const list = listEdges(store.calls.callsFrom(d.id), 'callee');
      return `${head}\n${list.length > 0 ? list.join('\n') : 'Nothing of the project was found being called (calls into libraries are not listed).'}`;
    });
    if (total > MAX_DEFINITIONS) parts.push(moreDefinitions(total));
    return parts.join('\n\n');
  });

  return {
    tools: {
      list_tree: {
        description:
          'List one level of the indexed project files. `dir` is a folder relative to the project root; omit it for the top. Shows sub-folders with file counts, and files with line counts.',
        inputSchema: listTreeInput,
        execute: listTree,
      },
      read_range: {
        description: `Read lines of an indexed file, with line numbers. Lines are 1-based and inclusive; at most ${MAX_READ_LINES} lines per call. \`path\` is relative to the project root, as list_tree shows it.`,
        inputSchema: readRangeInput,
        execute: readRange,
      },
      search: {
        description:
          'Full-text search over the stored code and configuration. Returns file paths with line ranges and a short snippet.',
        inputSchema: searchInput,
        execute: search,
      },
      find_symbol: {
        description: 'Find where a function, class, type or constant is defined. Returns relative path and line range.',
        inputSchema: findSymbolInput,
        execute: findSymbol,
      },
      callers: {
        description:
          'The functions that call or pass a named function, method or type, each with the file and line of the call and how sure the match is (certain, probable or ambiguous). `name` is the name as written; `file` (optional) picks one definition when several share the name. The calls are found by matching names, so check a step with read_range. Test files are listed last. For a language the index does not read calls in, it searches the stored code for the name and says so.',
        inputSchema: callInput,
        execute: callers,
      },
      callees: {
        description:
          "What a named function or method calls or passes as a value, each with the file and line where it is defined and how sure the match is (certain, probable or ambiguous). Only the project's own code is listed. `name` is the name as written; `file` (optional) picks one definition. For a language the index does not read calls in, it returns the function's code instead and says so.",
        inputSchema: callInput,
        execute: callees,
      },
    },
    calls: () => calls,
  };
}
