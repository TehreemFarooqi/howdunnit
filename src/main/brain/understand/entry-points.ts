import type { Store } from '../index/store';
import { PASSED_AS_VALUE } from './flow-walk';
import { isTestPath } from '../model/paths';
import { clean } from '../model/text';

// Where things start in the code, found from the call edges the index holds (index/calls.ts): the functions that no code outside the tests
// is shown to call and that call other code of the project, and the functions that code hands to something else as a value (a route, a
// handler, a callback registered with a framework) and that call other code. A programmer reads a system from such places, so the map
// planner is shown them, each with how much code it reaches by following certain and probable calls. The edges come from matching names,
// so the list is a help and not a proof: a call through an interface, by reflection or from another program is not in it.

/** The label of a function that only tests call. */
export const ONLY_TESTS = 'only tests call it';

/** The most starting points the planner is shown. */
export const MAX_START_POINTS = 40;
/** Following calls from one starting point stops counting at this many functions, so one very large reach cannot slow the digest down. */
const MAX_REACH = 5_000;
/** The most candidates whose reach is counted: those that call the most other functions first. */
const MAX_CANDIDATES = 3_000;

export interface EntryPoint {
  name: string;
  rel: string;
  line: number;
  /** True when other code hands it over as a value and nothing calls it: it is run by whatever it is registered with. */
  registered: boolean;
  /** True when no code outside the tests calls it and some test does: it may be a helper only tests use. */
  onlyTests: boolean;
  /** What the starting point reaches by following certain and probable calls: functions besides itself, their lines with its own, and the files with its own. */
  reach: { functions: number; lines: number; files: number; capped: boolean };
}

const oneLine = (s: string): string => clean(s, 120);

export function callEntryPoints(store: Store): EntryPoint[] {
  const fns = new Map<number, { name: string; rel: string; start: number; end: number; test: boolean }>();
  for (const r of store.symbols.codeFunctions()) {
    fns.set(r.id, { name: r.name, rel: r.rel, start: r.startLine, end: r.endLine, test: isTestPath(r.rel) });
  }
  if (fns.size === 0) return [];

  const out = new Map<number, number[]>();
  const called = new Set<number>();
  const testCalled = new Set<number>();
  const passed = new Set<number>();
  const edges = store.calls.confidentEdges();
  for (const e of edges) {
    const src = Number(e.src);
    const dst = Number(e.dst);
    if (src === dst || !fns.has(src) || !fns.has(dst) || fns.get(dst)!.test) continue;
    if (fns.get(src)!.test) {
      testCalled.add(dst);
      continue;
    }
    (out.get(src) ?? out.set(src, []).get(src)!).push(dst);
    (e.kind === 'value' ? passed : called).add(dst);
  }

  const candidates = [...out.keys()]
    .filter((id) => !called.has(id))
    .sort((a, b) => out.get(b)!.length - out.get(a)!.length || a - b)
    .slice(0, MAX_CANDIDATES);
  const found: EntryPoint[] = [];
  for (const id of candidates) {
    const self = fns.get(id)!;
    const seen = new Set<number>([id]);
    const files = new Set<string>([self.rel]);
    let lines = self.end - self.start + 1;
    let capped = false;
    for (const todo = [id]; todo.length > 0 && !capped;) {
      for (const next of out.get(todo.pop()!) ?? []) {
        if (seen.has(next)) continue;
        if (seen.size > MAX_REACH) {
          capped = true;
          break;
        }
        seen.add(next);
        todo.push(next);
        const f = fns.get(next)!;
        files.add(f.rel);
        lines += f.end - f.start + 1;
      }
    }
    found.push({
      name: oneLine(self.name),
      rel: self.rel,
      line: self.start,
      registered: passed.has(id),
      onlyTests: testCalled.has(id) && !passed.has(id),
      reach: { functions: seen.size - 1, lines, files: files.size, capped },
    });
  }
  found.sort(
    (a, b) =>
      Number(a.onlyTests) - Number(b.onlyTests) ||
      b.reach.lines - a.reach.lines ||
      b.reach.functions - a.reach.functions ||
      a.rel.localeCompare(b.rel) ||
      a.line - b.line,
  );
  return found.slice(0, MAX_START_POINTS);
}

const plural = (n: number, one: string, many: string): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** One line per starting point, largest reach first. */
export function renderEntryPoints(list: readonly EntryPoint[]): string {
  if (list.length === 0)
    return '(none found: the index holds no calls between functions of this project, so this list is empty)';
  return list
    .map((e) => {
      const more = e.reach.capped ? 'at least ' : '';
      const size = `reaches ${more}${plural(e.reach.functions, 'function', 'functions')}, about ${e.reach.lines.toLocaleString('en-US')} lines in ${plural(e.reach.files, 'file', 'files')}`;
      return `${e.name} (${e.rel}:${e.line}): ${size}${e.registered ? `; ${PASSED_AS_VALUE}` : e.onlyTests ? `; ${ONLY_TESTS}` : ''}`;
    })
    .join('\n');
}
