// Whether a pattern taken from a project file matches anywhere in a text. The pattern is untrusted, and a backtracking
// matcher can take for ever over one, so this one steps through all ways of matching at once: its time grows with the
// pattern's size times the text's length, whatever the pattern says.

type Test = (c: string) => boolean;
type Node =
  | { kind: 'char'; test: Test; cost?: number }
  | { kind: 'start' }
  | { kind: 'end' }
  | { kind: 'all'; parts: Node[] }
  | { kind: 'any'; options: Node[] }
  | { kind: 'repeat'; node: Node; min: number; max: number };

type Step =
  | { op: 'char'; test: Test; cost: number }
  | { op: 'start' }
  | { op: 'end' }
  | { op: 'jump'; to: number }
  | { op: 'split'; to: number; or: number }
  | { op: 'match' };

const MAX_PATTERN = 200;
const MAX_STEPS = 600;
const MAX_REPEAT = 20;
/** Building the steps: a repeated group that holds nothing adds none, so the steps alone do not bound this. */
const MAX_CALLS = 3000;

class Unsupported extends Error {}

const SETS: Record<string, Test> = {
  s: (c) => /\s/.test(c),
  d: (c) => c >= '0' && c <= '9',
  w: (c) => /[\p{L}\p{N}_]/u.test(c),
};
const CONTROLS: Record<string, string> = { n: '\n', t: '\t', r: '\r' };

function escape(c: string | undefined): Test {
  if (c === undefined) throw new Unsupported();
  if (SETS[c]) return SETS[c];
  const not = SETS[c.toLowerCase()];
  if (not) return (x) => !not(x);
  if (/[a-zA-Z0-9]/.test(c) && !CONTROLS[c]) throw new Unsupported();
  const plain = CONTROLS[c] ?? c;
  return (x) => x === plain;
}

function parse(source: string): Node {
  let at = 0;
  const any = (depth: number): Node => {
    const options = [all(depth)];
    while (source[at] === '|') {
      at++;
      options.push(all(depth));
    }
    return options.length === 1 ? options[0] : { kind: 'any', options };
  };
  const all = (depth: number): Node => {
    const parts: Node[] = [];
    while (at < source.length && source[at] !== '|' && source[at] !== ')') parts.push(repeated(depth));
    return { kind: 'all', parts };
  };
  const repeated = (depth: number): Node => {
    let node = atom(depth);
    for (;;) {
      const counted = /^\{(\d+)(,(\d*))?\}/.exec(source.slice(at, at + 12));
      const c = source[at];
      let min: number;
      let max: number;
      if (c === '*' || c === '+' || c === '?') {
        min = c === '+' ? 1 : 0;
        max = c === '?' ? 1 : Infinity;
        at++;
      } else if (counted) {
        min = Number(counted[1]);
        max = counted[2] === undefined ? min : counted[3] ? Number(counted[3]) : Infinity;
        if (min > MAX_REPEAT || (max !== Infinity && max > MAX_REPEAT)) throw new Unsupported();
        at += counted[0].length;
      } else return node;
      if (source[at] === '?')
        at++; // taking as little as it can finds a match in the same texts
      else if (source[at] === '+' || source[at] === '*') throw new Unsupported();
      node = { kind: 'repeat', node, min, max };
    }
  };
  const atom = (depth: number): Node => {
    const c = source[at++];
    if (c === '^') return { kind: 'start' };
    if (c === '$') return { kind: 'end' };
    if (c === '.') return { kind: 'char', test: (x) => x !== '\n' };
    if (c === '*' || c === '+' || c === '?') throw new Unsupported();
    if (c === '\\') return { kind: 'char', test: escape(source[at++]) };
    if (c === '[') return group();
    if (c !== '(') return { kind: 'char', test: (x) => x === c };
    if (source[at] === '?') {
      if (source[at + 1] !== ':') throw new Unsupported();
      at += 2;
    }
    if (depth > 20) throw new Unsupported();
    const inner = any(depth + 1);
    if (source[at++] !== ')') throw new Unsupported();
    return inner;
  };
  /** The characters between `[` and `]`. */
  const group = (): Node => {
    const not = source[at] === '^';
    if (not) at++;
    const tests: Test[] = [];
    const single = (): string | Test => {
      const c = source[at++];
      if (c !== '\\') return c;
      const next = source[at++];
      return next !== undefined && SETS[next.toLowerCase()] ? escape(next) : (CONTROLS[next] ?? next);
    };
    for (let first = true; first || source[at] !== ']'; first = false) {
      if (at >= source.length) throw new Unsupported();
      const from = single();
      if (typeof from !== 'string') tests.push(from);
      else if (source[at] === '-' && source[at + 1] !== undefined && source[at + 1] !== ']') {
        at++;
        const to = single();
        if (typeof to !== 'string' || to < from) throw new Unsupported();
        tests.push((x) => x >= from && x <= to);
      } else tests.push((x) => x === from);
    }
    at++;
    return { kind: 'char', test: (x) => tests.some((t) => t(x)) !== not, cost: tests.length };
  };
  const node = any(0);
  if (at < source.length) throw new Unsupported();
  return node;
}

function emit(node: Node, steps: Step[], calls: { left: number }): void {
  if (steps.length > MAX_STEPS || --calls.left < 0) throw new Unsupported();
  if (node.kind === 'char') steps.push({ op: 'char', test: node.test, cost: node.cost ?? 1 });
  else if (node.kind === 'start' || node.kind === 'end') steps.push({ op: node.kind });
  else if (node.kind === 'all') node.parts.forEach((p) => emit(p, steps, calls));
  else if (node.kind === 'any') {
    const ends: Array<{ op: 'jump'; to: number }> = [];
    node.options.forEach((option, i) => {
      const split = { op: 'split' as const, to: steps.length + 1, or: 0 };
      if (i < node.options.length - 1) steps.push(split);
      emit(option, steps, calls);
      if (i < node.options.length - 1) {
        const end = { op: 'jump' as const, to: 0 };
        steps.push(end);
        ends.push(end);
        split.or = steps.length;
      }
    });
    for (const end of ends) end.to = steps.length;
  } else {
    for (let i = 0; i < node.min; i++) emit(node.node, steps, calls);
    if (node.max === Infinity) {
      const loop = steps.length;
      const split = { op: 'split' as const, to: loop + 1, or: 0 };
      steps.push(split);
      emit(node.node, steps, calls);
      steps.push({ op: 'jump', to: loop });
      split.or = steps.length;
    } else
      for (let i = node.min; i < node.max; i++) {
        const split = { op: 'split' as const, to: steps.length + 1, or: 0 };
        steps.push(split);
        emit(node.node, steps, calls);
        split.or = steps.length;
      }
  }
}

/** How much matching all the patterns of one project may take. */
export interface Budget {
  left: number;
}

/**
 * A matcher for a pattern in the usual notation, or null for one it cannot follow. `^` and `$` stand at the start and end
 * of a line. The matcher answers whether the pattern matches anywhere in `text`, or null when the budget ran out.
 */
export function matcher(source: string): ((text: string, budget: Budget) => boolean | null) | null {
  if (source.length > MAX_PATTERN) return null;
  const steps: Step[] = [];
  try {
    emit(parse(source), steps, { left: MAX_CALLS });
  } catch {
    return null;
  }
  steps.push({ op: 'match' });
  return (text, budget) => {
    const seen = new Int32Array(steps.length).fill(-1);
    let waiting: number[] = [];
    for (let i = 0; i <= text.length; i++) {
      const todo = [...waiting, 0];
      const next: number[] = [];
      while (todo.length) {
        const n = todo.pop()!;
        if (seen[n] === i) continue;
        seen[n] = i;
        const step = steps[n];
        budget.left -= step.op === 'char' ? step.cost : 1;
        if (budget.left < 0) return null;
        if (step.op === 'match') return true;
        if (step.op === 'jump') todo.push(step.to);
        else if (step.op === 'split') todo.push(step.to, step.or);
        else if (step.op === 'start') {
          if (i === 0 || text[i - 1] === '\n') todo.push(n + 1);
        } else if (step.op === 'end') {
          if (i === text.length || text[i] === '\n') todo.push(n + 1);
        } else if (i < text.length && step.test(text[i])) next.push(n + 1);
      }
      waiting = next;
    }
    return false;
  };
}
