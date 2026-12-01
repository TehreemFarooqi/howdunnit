import type { CallEdgeRow, FileIndexRow, Store } from '../index/store';
import { isTestPath } from '../model/paths';
import { clean } from '../model/text';

// The flow of a functionality: what runs, in the order it runs. From the functions of the files where the functionality starts, the walk
// follows the call edges the index holds (index/calls.ts) depth first, certain and probable steps before ambiguous ones, each function
// once, test files skipped. The result is an outline for the writer (one line per function, with its file, line and how sure the step is),
// the files in the order the walk first reached them, and the functions of the functionality that nothing reached, each with the reason
// it can be seen from the edges. The edges come from matching names, so the outline is a map and not a proof: the code decides.
//
// Where the walk starts: the functions the map names in its starting files first, then every other function of those files that no code
// calls (an entry point the map did not name). When the map names none that exists, every function of the starting files starts it, and
// the outline says so.
//
// A step that leaves the functionality names the functionality it enters, by title, and the walk stops there. A functionality whose
// functions have no usable call edge at all (a language the index does not read calls in) gets no outline and no list, and says so.

/** The most lines of an outline. */
export const MAX_OUTLINE_LINES = 200;
/** The levels below a starting function that are shown in full; deeper functions are counted on the line of their ancestor. */
export const SHOWN_LEVELS = 3;
/** The most entries of the list of functions nothing reaches. */
export const MAX_UNREACHED = 100;

export const NO_CALL_FOUND = 'no call found in the project';
export const PASSED_AS_VALUE =
  'passed as a value, so something else runs it later (a framework, or a list of functions the code calls)';
export const OUTLINE_UNAVAILABLE =
  'The flow outline is not available for this functionality: the index found no calls between its functions (the language may not be one it reads calls in). Its files are given in the order of their imports.';
/** Marks a starting function the map did not name. */
export const UNNAMED_START = ', also in a starting file, not named by the map';

export interface FlowWalk {
  /** False when the functionality has no usable call edge: `outline` then says so, and `files` and `unreached` are empty. */
  available: boolean;
  outline: string;
  unreached: string;
  /** The functionality's files in the order the walk first reached one of their functions. */
  files: string[];
  /**
   * The starting functions the walk began from, in the order it walked them, each with the files of the functionality that the walk
   * reached from it: every function reached first from this one, to any depth, whatever the outline shows of it. A function reached
   * from an earlier starting function belongs to that one, so the walks do not overlap.
   */
  roots: FlowRoot[];
}

export interface FlowRoot {
  /** The outline's line for the starting function: its name, file and line, and how it came to start the walk. */
  head: string;
  files: string[];
}

const oneLine = (s: string): string => clean(s, 200);

/** An edge the walk and the labels use: an ambiguous edge found by a token scan is a guess among many and is ignored. */
const usable = (e: CallEdgeRow): boolean => !(e.tier === 'ambiguous' && e.scan);

const CALLABLE = new Set(['function', 'method']);

interface OutLine {
  depth: number;
  text: string;
  deeper: number;
}

interface Frame {
  edges: CallEdgeRow[];
  next: number;
  depth: number;
  line: OutLine | null;
}

interface Fn {
  id: number;
  name: string;
  startLine: number;
  endLine: number;
}

export interface WalkInput {
  /** The files of the functionality (paths). */
  members: ReadonlySet<string>;
  /** The files where it starts, in order, with the functions the map named there. */
  starting: ReadonlyArray<{ rel: string; starts?: string[] }>;
  /** The index's file table, when the caller has read it already. */
  rows?: ReadonlyMap<string, FileIndexRow> | readonly FileIndexRow[];
}

/** The functions of a file that are not inside another function (their calls belong to the outer one), in line order. One sort and one sweep. */
function outerFunctions(store: Store, row: FileIndexRow): Fn[] {
  const callable = store.symbols.symbolRefsOfFile(row.id).filter((s) => CALLABLE.has(s.kind));
  callable.sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine);
  const out: Fn[] = [];
  let outer: Fn | null = null;
  for (const s of callable) {
    const f = { id: s.id, name: s.name, startLine: s.startLine, endLine: s.endLine };
    const same = outer !== null && s.startLine === outer.startLine && s.endLine === outer.endLine;
    if (outer && s.startLine <= outer.endLine && s.endLine <= outer.endLine && !same) continue;
    out.push(f);
    if (!outer || s.endLine > outer.endLine || s.startLine > outer.endLine) outer = f;
  }
  return out;
}

export function flowWalk(store: Store, topicId: string, input: WalkInput): FlowWalk {
  const rowList = input.rows
    ? Array.isArray(input.rows)
      ? (input.rows as FileIndexRow[])
      : [...(input.rows as ReadonlyMap<string, FileIndexRow>).values()]
    : store.fileTable.fileIndexRows();
  const byRel = new Map(rowList.map((r) => [r.rel, r] as const));
  const none: FlowWalk = { available: false, outline: '', unreached: '', files: [], roots: [] };

  const memberRows = [...input.members].flatMap((rel) => {
    const r = byRel.get(rel);
    return r && r.role === 'code' && !isTestPath(r.rel) ? [r] : [];
  });
  if (memberRows.length === 0) return none;
  const fnsByFile = new Map(memberRows.map((r) => [r.rel, outerFunctions(store, r)] as const));

  // The edges of a function, read once: the usable ones going out, and every one coming in.
  const outMemo = new Map<number, CallEdgeRow[]>();
  const inMemo = new Map<number, CallEdgeRow[]>();
  const allInMemo = new Map<number, CallEdgeRow[]>();
  /** Every edge coming in, usable or not, read once. */
  const allInto = (id: number): CallEdgeRow[] => {
    let e = allInMemo.get(id);
    if (!e) allInMemo.set(id, (e = store.calls.callsTo(id)));
    return e;
  };
  const from = (id: number): CallEdgeRow[] => {
    let e = outMemo.get(id);
    if (!e) outMemo.set(id, (e = store.calls.callsFrom(id).filter(usable)));
    return e;
  };
  const into = (id: number): CallEdgeRow[] => {
    let e = inMemo.get(id);
    if (!e) inMemo.set(id, (e = allInto(id).filter(usable)));
    return e;
  };

  // No usable edge from or to any function of the functionality: nothing to walk.
  let anyEdge = false;
  for (const fns of fnsByFile.values()) {
    for (const f of fns) {
      if (from(f.id).length > 0 || into(f.id).length > 0) {
        anyEdge = true;
        break;
      }
    }
    if (anyEdge) break;
  }
  if (!anyEdge) return { ...none, outline: OUTLINE_UNAVAILABLE };

  const titles = new Map(
    store.topics
      .all()
      .filter((t) => t.status !== 'dropped' && t.id !== topicId)
      .map((t) => [t.id, t.title] as const),
  );
  const ownersOf = new Map<string, string[]>();
  for (const id of titles.keys())
    for (const f of store.topics.topicFiles(id))
      ownersOf.set(f.rel, [...(ownersOf.get(f.rel) ?? []), oneLine(titles.get(id)!)]);

  const visited = new Set<number>();
  const reachedFiles: string[] = [];
  const reachedSet = new Set<string>();
  const lines: OutLine[] = [];
  let hidden = 0;
  const outRoots: FlowRoot[] = [];
  let rootFiles: string[] = [];
  const touchFile = (rel: string): void => {
    if (!rootFiles.includes(rel)) rootFiles.push(rel);
    if (!reachedSet.has(rel)) {
      reachedSet.add(rel);
      reachedFiles.push(rel);
    }
  };

  const stack: Frame[] = [];
  const show = (depth: number, text: string): OutLine | null => {
    if (depth > SHOWN_LEVELS) {
      const anc = stack[SHOWN_LEVELS]?.line;
      if (anc) anc.deeper += 1;
      else hidden += 1; // the line these steps hang from was cut by the line limit
      return null;
    }
    if (lines.length >= MAX_OUTLINE_LINES - 1) {
      hidden += 1;
      return null;
    }
    const line: OutLine = { depth, text, deeper: 0 };
    lines.push(line);
    return line;
  };

  const enter = (id: number, name: string, rel: string, at: number, depth: number, how: string): void => {
    visited.add(id);
    touchFile(rel);
    const line = show(depth, `${name} (${rel}:${at})${how}`);
    stack.push({ edges: from(id), next: 0, depth, line });
  };

  // Where the walk starts: what the map names first, then the functions other functionalities call, then the entry points it did not name; if it names none that exists, every function.
  const roots: Array<{ id: number; name: string; rel: string; line: number; how: string }> = [];
  const wanted = [...new Set(input.starting.flatMap((s) => s.starts ?? []))];
  const named = new Set<number>();
  for (const s of input.starting) {
    for (const n of s.starts ?? []) {
      for (const f of fnsByFile.get(s.rel) ?? []) {
        if (f.name !== n || named.has(f.id)) continue;
        named.add(f.id);
        roots.push({ id: f.id, name: oneLine(f.name), rel: s.rel, line: f.startLine, how: '' });
      }
    }
  }
  let note = '';
  if (wanted.length > 0 && named.size === 0) {
    note = `Note: the starting points the map names (${wanted.map(oneLine).join(', ')}) were not found among the functions of the starting files, so the walk starts from every function of those files.`;
  }
  const everyFunction = wanted.length === 0 || named.size === 0;
  // A function of this functionality that code of another functionality calls is an entry into it: a root, marked with who calls it.
  const entered = new Set<number>();
  const inRel = [...input.starting.map((s) => s.rel), ...memberRows.map((r) => r.rel)];
  for (const rel of new Set(inRel)) {
    for (const f of fnsByFile.get(rel) ?? []) {
      if (named.has(f.id)) continue;
      const caller = allInto(f.id).find(
        (e) => !isTestPath(e.srcRel) && !input.members.has(e.srcRel) && (ownersOf.get(e.srcRel)?.length ?? 0) > 0,
      );
      if (!caller) continue;
      entered.add(f.id);
      roots.push({
        id: f.id,
        name: oneLine(f.name),
        rel,
        line: f.startLine,
        how: `, entered from ${oneLine(caller.srcName)} in ${ownersOf
          .get(caller.srcRel)!
          .map((o) => `"${o}"`)
          .join(', ')}`,
      });
    }
  }
  for (const s of input.starting) {
    for (const f of fnsByFile.get(s.rel) ?? []) {
      if (named.has(f.id) || entered.has(f.id)) continue;
      // An entry point the map did not name: nothing in the code calls it.
      if (everyFunction) roots.push({ id: f.id, name: oneLine(f.name), rel: s.rel, line: f.startLine, how: '' });
      else if (!allInto(f.id).some((e) => !isTestPath(e.srcRel)))
        roots.push({ id: f.id, name: oneLine(f.name), rel: s.rel, line: f.startLine, how: UNNAMED_START });
    }
  }

  for (const start of roots) {
    if (visited.has(start.id)) continue;
    rootFiles = [];
    outRoots.push({ head: `${start.name} (${start.rel}:${start.line})${start.how}`, files: rootFiles });
    enter(start.id, start.name, start.rel, start.line, 0, start.how);
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (top.next >= top.edges.length) {
        stack.pop();
        continue;
      }
      const e = top.edges[top.next++];
      if (visited.has(e.dst) || isTestPath(e.dstRel)) continue;
      const how = `, ${e.tier}${e.kind === 'value' ? ', passed as a value' : ''}`;
      const depth = top.depth + 1;
      if (input.members.has(e.dstRel)) {
        enter(e.dst, oneLine(e.dstName), e.dstRel, e.dstLine, depth, how);
      } else {
        visited.add(e.dst);
        const owners = ownersOf.get(e.dstRel);
        const where =
          owners && owners.length > 0
            ? `leaves this functionality: ${owners.map((o) => `"${o}"`).join(', ')}`
            : 'leaves this functionality: in no functionality of the map';
        show(depth, `${oneLine(e.dstName)} (${e.dstRel}:${e.dstLine})${how}, ${where}`);
      }
    }
  }

  const outLines = lines.map(
    (l) =>
      `${'  '.repeat(l.depth)}${l.text}${l.deeper > 0 ? `, ${l.deeper} deeper ${l.deeper === 1 ? 'step' : 'steps'} not shown` : ''}`,
  );
  if (hidden > 0)
    outLines.push(`... and ${hidden} more steps not shown (the outline holds at most ${MAX_OUTLINE_LINES} lines)`);
  if (outLines.length === 0) outLines.push('(no function of the starting files was found)');
  if (note) outLines.unshift(note);

  // The functions nothing reached, in the order of the files the walk reached, then the others. A function that is called only from
  // another function nothing reaches is a consequence of it, not a finding. Each function is counted once, under the first root (in this
  // order) that leads to it, and is not listed again.
  const fileOrder = [...reachedFiles, ...memberRows.map((r) => r.rel).filter((r) => !reachedSet.has(r))];
  const loose: Array<{ id: number; name: string; rel: string; line: number; label: Label }> = [];
  for (const rel of fileOrder) {
    for (const f of fnsByFile.get(rel) ?? [])
      if (!visited.has(f.id))
        loose.push({
          id: f.id,
          name: oneLine(f.name),
          rel,
          line: f.startLine,
          label: labelOf(into(f.id), input.members),
        });
  }
  const covered = new Set<number>();
  const leadsTo = new Map<number, number>();
  for (const root of loose) {
    if (!root.label.root || covered.has(root.id)) continue;
    const seen = new Set<number>([root.id]);
    const todo = [root.id];
    let n = 0;
    while (todo.length > 0) {
      for (const e of from(todo.pop()!)) {
        if (
          seen.has(e.dst) ||
          visited.has(e.dst) ||
          covered.has(e.dst) ||
          !input.members.has(e.dstRel) ||
          isTestPath(e.dstRel)
        )
          continue;
        seen.add(e.dst);
        todo.push(e.dst);
        covered.add(e.dst);
        n += 1;
      }
    }
    leadsTo.set(root.id, n);
  }
  const unreached: string[] = [];
  let more = 0;
  for (const f of loose) {
    if (covered.has(f.id)) continue;
    if (unreached.length >= MAX_UNREACHED) {
      more += 1;
      continue;
    }
    const n = leadsTo.get(f.id) ?? 0;
    unreached.push(
      `- ${f.name} (${f.rel}:${f.line}): ${f.label.text}${n > 0 ? `; it leads to ${n} more ${n === 1 ? 'function' : 'functions'} that nothing else reaches` : ''}`,
    );
  }
  if (more > 0) unreached.push(`... and ${more} more functions not listed`);

  return {
    available: true,
    outline: outLines.join('\n'),
    unreached: unreached.join('\n'),
    files: reachedFiles,
    roots: outRoots,
  };
}

interface Label {
  text: string;
  /** False when the function is called from another function that is not reached: it hangs from that one. */
  root: boolean;
}

/** Why a function nothing reached is not in the flow, as far as the edges show. */
function labelOf(incoming: readonly CallEdgeRow[], members: ReadonlySet<string>): Label {
  const code = incoming.filter((e) => !isTestPath(e.srcRel));
  if (code.some((e) => e.kind === 'value')) return { text: PASSED_AS_VALUE, root: true };
  const caller = code[0];
  if (caller && members.has(caller.srcRel))
    return {
      text: `called only from ${oneLine(caller.srcName)} (${caller.srcRel}:${caller.line}), which the flow does not reach`,
      root: false,
    };
  if (caller)
    return {
      text: `called only from ${oneLine(caller.srcName)} (${caller.srcRel}:${caller.line}), outside this functionality`,
      root: true,
    };
  return { text: incoming.length > 0 ? `${NO_CALL_FOUND}; only tests call it` : NO_CALL_FOUND, root: true };
}
