import { afterEach, describe, expect, it, vi } from 'vitest';
import { chunkFile } from '../../../../src/main/brain/index/chunks';
import { resolveCalls } from '../../../../src/main/brain/index/calls';
import { extractFacts } from '../../../../src/main/brain/index/facts';
import { Store } from '../../../../src/main/brain/index/store';
import { flowCode, flowOrder } from '../../../../src/main/brain/understand/flow-code';
import {
  MAX_OUTLINE_LINES,
  NO_CALL_FOUND,
  OUTLINE_UNAVAILABLE,
  PASSED_AS_VALUE,
  flowWalk,
  UNNAMED_START,
} from '../../../../src/main/brain/understand/flow-walk';
import type { Topic, TopicFile } from '../../../../src/main/brain/model/topic';
import { understandTools } from '../../../../src/main/brain/understand/tools';
import { pageMessage } from '../../../../src/main/brain/understand/prompts';
import { ONLY_TESTS } from '../../../../src/main/brain/understand/entry-points';

// The flow of a functionality: the walk over the call edges, the outline, the order of the code and the functions nothing reaches.

const topic = (id: string): Topic => ({
  id,
  kind: 'functionality',
  parent: null,
  title: `Title of ${id}`,
  summary: 'Planned.',
  importance: 3,
  aliases: [],
  depth: 0,
  status: 'planned',
  updatedAt: 0,
});

const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
});

/** A store holding the files, read the way the index reads them (calls resolved, code stored), and the given map. */
async function build(files: Record<string, string>, map: TopicFile[], topics = ['t', 'o']): Promise<Store> {
  const store = new Store(':memory:');
  stores.push(store);
  for (const [rel, src] of Object.entries(files)) {
    const facts = await extractFacts(rel, src);
    const lines = src.split('\n');
    store.fileTable.replaceFileIndex({
      path: `/p/${rel}`,
      rel,
      lang: facts.lang,
      role: facts.role,
      method: facts.method,
      lines: lines.length,
      pathTokens: rel,
      symbolTokens: '',
      symbols: facts.symbols,
      imports: facts.imports,
      uses: facts.uses,
      fnInfo: facts.fnInfo,
      aliases: facts.aliases,
      comments: facts.comments ?? [],
    });
    store.docs.replaceSource(`/p/${rel}`, chunkFile(rel, src, `/p/${rel}`, 1));
  }
  resolveCalls(store);
  store.topics.replaceMap(topics.map(topic), map, []);
  return store;
}

const start = (rel: string, starts?: string[]): TopicFile => ({
  topicId: 't',
  rel,
  role: 'entry',
  ...(starts ? { starts } : {}),
});
const member = (rel: string, role: TopicFile['role'] = 'core'): TopicFile => ({ topicId: 't', rel, role });

const walkOf = (store: Store, files: TopicFile[]): ReturnType<typeof flowWalk> =>
  flowWalk(store, 't', {
    members: new Set(files.map((f) => f.rel)),
    starting: files.filter((f) => f.role === 'entry'),
  });

const GO = {
  'h/start.go': `package h

func Handle() {
	parse()
	Validate()
	Elsewhere()
}

func parse() {
	deep1()
}

func deep1() {
	deep2()
}

func deep2() {
	deep3()
}

func deep3() {
	deep4()
}

func deep4() {
}
`,
  'h/util.go': `package h

func orphan() {
}

func onlyTest() {
}

func wire() {
	register(Handler)
}

func Handler() {
}

func register(f func()) {
}

func Hooked() {
}

func Entered() {
}
`,
  'h/rules.go': 'package h\n\nfunc Validate() {\n}\n',
  'h/start_test.go': 'package h\n\nfunc TestHandle() {\n\tHandle()\n\tonlyTest()\n}\n',
  'other/other.go':
    'package other\n\nfunc Elsewhere() {\n\tbeyond()\n}\n\nfunc beyond() {\n}\n\nfunc hook() {\n\tEntered()\n}\n',
  'free/free.go': 'package free\n\nfunc free() {\n\tregister(Hooked)\n}\n',
};
const GO_MAP = [
  start('h/start.go', ['Handle']),
  member('h/rules.go', 'support'),
  member('h/util.go', 'support'),
  { topicId: 'o', rel: 'other/other.go', role: 'entry' as const },
];
const GO_MEMBERS = [start('h/start.go', ['Handle']), member('h/rules.go', 'support'), member('h/util.go', 'support')];

describe('the outline of a functionality', () => {
  it('follows the calls depth first, each step with its file, line and how sure it is, certain before probable', async () => {
    const store = await build(GO, GO_MAP);
    const w = walkOf(store, GO_MEMBERS);
    expect(w.available).toBe(true);
    const lines = w.outline.split('\n');
    expect(lines[0]).toBe('Handle (h/start.go:3)');
    // parse is in the same file (certain) and goes first; Validate (same folder) and Elsewhere (defined once) are probable, in the order of the calls.
    expect(lines[1]).toBe('  parse (h/start.go:9), certain');
    expect(lines.indexOf('  parse (h/start.go:9), certain')).toBeLessThan(
      lines.findIndex((l) => l.includes('Validate')),
    );
    expect(lines.find((l) => l.includes('Validate'))).toBe('  Validate (h/rules.go:3), probable');
    expect(lines.findIndex((l) => l.includes('Validate'))).toBeLessThan(
      lines.findIndex((l) => l.includes('Elsewhere')),
    );
  });

  it('shows three levels below a starting function in full and counts the deeper ones on the line above them', async () => {
    const store = await build(GO, GO_MAP);
    const lines = walkOf(store, GO_MEMBERS).outline.split('\n');
    expect(lines).toContain('      deep2 (h/start.go:17), certain, 2 deeper steps not shown');
    expect(lines.some((l) => l.includes('deep3 ('))).toBe(false);
    expect(lines.some((l) => l.includes('deep4 ('))).toBe(false);
  });

  it('holds at most 200 lines and says how many steps it left out', async () => {
    const calls = Array.from({ length: 300 }, (_, i) => `\tf${i}()`).join('\n');
    const defs = Array.from({ length: 300 }, (_, i) => `func f${i}() {\n}`).join('\n\n');
    const store = await build({ 'a/a.go': `package a\n\nfunc Run() {\n${calls}\n}\n\n${defs}\n` }, [start('a/a.go')]);
    const w = walkOf(store, [start('a/a.go')]);
    const lines = w.outline.split('\n');
    expect(lines).toHaveLength(MAX_OUTLINE_LINES);
    expect(lines[lines.length - 1]).toMatch(/^\.\.\. and 102 more steps not shown/);
    // Everything was still reached, so none of it is listed as unreached.
    expect(w.unreached).toBe('');
  });

  it('stops at a step that leaves the functionality and names the other functionality by its title', async () => {
    const store = await build(GO, GO_MAP);
    const outline = walkOf(store, GO_MEMBERS).outline;
    expect(outline).toContain('  Elsewhere (other/other.go:3), probable, leaves this functionality: "Title of o"');
    expect(outline).not.toContain('beyond');
  });

  it('skips test files', async () => {
    const store = await build(GO, GO_MAP);
    const w = walkOf(store, GO_MEMBERS);
    expect(w.outline).not.toContain('TestHandle');
    expect(w.unreached).not.toContain('TestHandle');
    expect(w.unreached).not.toContain('start_test.go');
  });

  it('names a function in no functionality as such', async () => {
    const store = await build(GO, [start('h/start.go', ['Handle']), member('h/rules.go', 'support')], ['t']);
    expect(walkOf(store, GO_MEMBERS).outline).toContain(
      'Elsewhere (other/other.go:3), probable, leaves this functionality: in no functionality of the map',
    );
  });

  it('visits a function once even when it is called twice or in a cycle', async () => {
    const store = await build({ 'a/a.go': 'package a\n\nfunc A() {\n\tB()\n\tB()\n}\n\nfunc B() {\n\tA()\n}\n' }, [
      start('a/a.go'),
    ]);
    const lines = walkOf(store, [start('a/a.go')]).outline.split('\n');
    expect(lines).toEqual(['A (a/a.go:3)', '  B (a/a.go:8), certain']);
  });
});

describe('the starting functions and the files each reaches', () => {
  it('names each starting function with every file of the functionality its walk reaches, to any depth', async () => {
    const store = await build(GO, GO_MAP);
    const w = walkOf(store, GO_MEMBERS);
    expect(w.roots[0]).toEqual({ head: 'Handle (h/start.go:3)', files: ['h/start.go', 'h/rules.go'] });
    // A function reached from an earlier starting function is not walked again from a later one.
    const heads = w.roots.map((r) => r.head);
    expect(new Set(heads).size).toBe(heads.length);
    expect(w.roots.map((r) => r.head.split(' ')[0])).toContain('Entered');
  });

  it('does not cut the files by the depth the outline shows or by its line limit', async () => {
    const calls = Array.from({ length: 300 }, (_, i) => `\tf${i}()`).join('\n');
    const defs = Array.from({ length: 300 }, (_, i) => `func f${i}() {\n}`).join('\n\n');
    const files = {
      'a/a.go': `package a\n\nfunc Run() {\n${calls}\n\tLast()\n}\n\n${defs}\n`,
      'a/z.go': 'package a\n\nfunc Last() {\n\tdeepest()\n}\n\nfunc deepest() {\n}\n',
    };
    const store = await build(files, [start('a/a.go', ['Run']), member('a/z.go')]);
    const w = flowWalk(store, 't', { members: new Set(['a/a.go', 'a/z.go']), starting: [start('a/a.go', ['Run'])] });
    expect(w.outline.split('\n').some((l) => l.includes('Last ('))).toBe(false);
    expect(w.roots).toEqual([{ head: 'Run (a/a.go:3)', files: ['a/a.go', 'a/z.go'] }]);
  });

  it('has no starting function when there is no outline', async () => {
    const store = await build({ 'a/a.go': 'package a\n\nfunc One() {\n}\n' }, [start('a/a.go')]);
    expect(walkOf(store, [start('a/a.go')]).roots).toEqual([]);
  });
});

describe('what nothing reaches', () => {
  it('lists a function nothing calls, one called only by tests, and one passed as a value from code that is itself not reached', async () => {
    const store = await build(GO, GO_MAP);
    const un = walkOf(store, GO_MEMBERS).unreached.split('\n');
    expect(un).toContain(`- orphan (h/util.go:3): ${NO_CALL_FOUND}`);
    expect(un).toContain(`- onlyTest (h/util.go:6): ${NO_CALL_FOUND}; ${ONLY_TESTS}`);
    expect(un).toContain(`- Hooked (h/util.go:19): ${PASSED_AS_VALUE}`);
    // Handler is passed by wire, an unreached root: it is counted on wire's line and not listed again.
    expect(un.some((l) => l.startsWith('- Handler '))).toBe(false);
    // wire itself is called from nowhere.
    expect(un.find((l) => l.startsWith('- wire (h/util.go:9): '))).toBe(
      `- wire (h/util.go:9): ${NO_CALL_FOUND}; it leads to 2 more functions that nothing else reaches`,
    );
  });

  it('does not list what the walk reached', async () => {
    const store = await build(GO, GO_MAP);
    const un = walkOf(store, GO_MEMBERS).unreached;
    for (const name of ['Handle', 'parse', 'deep4', 'Validate']) expect(un).not.toContain(`- ${name} (`);
  });

  it('says a function is called only from one the walk did not reach, and that the starting function is not listed', async () => {
    const map = [start('a/a.go', ['Run']), member('a/b.go')];
    const store = await build(
      {
        'a/a.go': 'package a\n\nfunc Run() {\n}\n',
        'a/b.go': 'package a\n\nfunc stray() {\n\thelper()\n}\n\nfunc helper() {\n}\n',
      },
      map,
    );
    const un = walkOf(store, map).unreached.split('\n');
    // helper hangs from stray: it is counted on stray's line and not listed on its own.
    expect(un).toEqual([`- stray (a/b.go:3): ${NO_CALL_FOUND}; it leads to 1 more function that nothing else reaches`]);
  });

  const SHARED = (order: 'r1 first' | 'r2 first'): string => {
    const r1 = 'func r1() {\n\tshared()\n\tonlyOne()\n\tPassed()\n}\n';
    const r2 = 'func r2() {\n\tshared()\n}\n';
    const rest =
      'func shared() {\n}\n\nfunc onlyOne() {\n}\n\nfunc Passed() {\n}\n\nfunc r3() {\n\tregister(Passed)\n}\n\nfunc register(f func()) {\n}\n';
    return `package u\n\n${order === 'r1 first' ? `${r1}\n${r2}` : `${r2}\n${r1}`}\n${rest}`;
  };

  it('counts a function once, under the first root that leads to it, and does not list it again', async () => {
    for (const order of ['r1 first', 'r2 first'] as const) {
      const map = [start('a/a.go', ['Run']), member('u/u.go')];
      const store = await build({ 'a/a.go': 'package a\n\nfunc Run() {\n}\n', 'u/u.go': SHARED(order) }, map);
      const un = walkOf(store, map).unreached.split('\n');
      const names = un.map((l) => /^- (\w+) /.exec(l)?.[1]);
      // shared, onlyOne, Passed and register are never listed on their own: they are counted under a root.
      for (const n of ['shared', 'onlyOne', 'Passed', 'register']) expect(names).not.toContain(n);
      // Every function that nothing reaches appears once, as a line or in one root's count: 7 in the file.
      const counts = un.map((l) => Number(/leads to (\d+) more/.exec(l)?.[1] ?? 0));
      expect(names.length + counts.reduce((a, b) => a + b, 0)).toBe(7);
      // The first root in file order takes the shared function.
      const first = order === 'r1 first' ? 'r1' : 'r2';
      expect(un.find((l) => l.startsWith(`- ${first} `))).toMatch(/leads to \d+ more/);
    }
  });
});

describe('entries from other functionalities', () => {
  it('walks a function another functionality calls as a root, marked with its caller, not as unreached', async () => {
    const store = await build(GO, GO_MAP);
    const w = walkOf(store, GO_MEMBERS);
    const lines = w.outline.split('\n');
    const at = lines.indexOf('Entered (h/util.go:22), entered from hook in "Title of o"');
    expect(at).toBeGreaterThan(-1);
    // Named start first (Handle), the entry after the whole of its walk, before the uncalled functions of the starting file.
    expect(lines[0]).toBe('Handle (h/start.go:3)');
    expect(lines.findIndex((l) => l.startsWith('orphan'))).toBe(-1);
    expect(w.unreached).not.toContain('Entered');
  });

  it('puts the entry before the unnamed uncalled functions of the starting files', async () => {
    const files = {
      'a/a.go': 'package a\n\nfunc Named() {\n}\n\nfunc Loose() {\n}\n\nfunc Entry() {\n}\n',
      'b/b.go': 'package b\n\nfunc Caller() {\n\tEntry()\n}\n',
    };
    const map = [start('a/a.go', ['Named']), { topicId: 'o', rel: 'b/b.go', role: 'entry' as const }];
    const store = await build(files, map);
    expect(walkOf(store, [start('a/a.go', ['Named'])]).outline.split('\n')).toEqual([
      'Named (a/a.go:3)',
      'Entry (a/a.go:9), entered from Caller in "Title of o"',
      `Loose (a/a.go:6)${UNNAMED_START}`,
    ]);
  });

  it('does not count a caller in a test file, or in a file no functionality owns', async () => {
    const files = {
      'a/a.go': 'package a\n\nfunc Named() {\n}\n\nfunc ByTest() {\n}\n\nfunc ByFree() {\n}\n',
      'a/a_test.go': 'package a\n\nfunc TestX() {\n\tByTest()\n}\n',
      'f/f.go': 'package f\n\nfunc Free() {\n\tByFree()\n}\n',
    };
    const map = [start('a/a.go', ['Named'])];
    const store = await build(files, map);
    const lines = walkOf(store, map).outline.split('\n');
    expect(lines.some((l) => l.includes('entered from'))).toBe(false);
  });

  it('keeps "called only from" for a caller inside the functionality that is itself not reached', async () => {
    const map = [start('a/a.go', ['Run']), member('a/b.go')];
    const store = await build(
      {
        'a/a.go': 'package a\n\nfunc Run() {\n}\n',
        'a/b.go': 'package a\n\nfunc stray() {\n\thelper()\n}\n\nfunc helper() {\n}\n',
      },
      map,
    );
    expect(walkOf(store, map).unreached).toContain('stray');
  });
});

describe('where the walk starts', () => {
  const SRC =
    'package a\n\nfunc Named() {\n\thelper()\n}\n\nfunc Extra() {\n\tother()\n}\n\nfunc helper() {\n}\n\nfunc other() {\n}\n';

  it('walks the functions the map names first, then the entry points it did not name, marked as such', async () => {
    const map = [start('a/a.go', ['Named'])];
    const store = await build({ 'a/a.go': SRC }, map);
    const w = walkOf(store, map);
    expect(w.outline.split('\n')).toEqual([
      'Named (a/a.go:3)',
      '  helper (a/a.go:11), certain',
      `Extra (a/a.go:7)${UNNAMED_START}`,
      '  other (a/a.go:14), certain',
    ]);
    expect(w.unreached).toBe('');
  });

  it('says so in one line, and starts from every function of the starting files, when the names match nothing', async () => {
    const map = [start('a/a.go', ['Nope', 'NotThere'])];
    const store = await build({ 'a/a.go': SRC }, map);
    const lines = walkOf(store, map).outline.split('\n');
    expect(lines[0]).toBe(
      'Note: the starting points the map names (Nope, NotThere) were not found among the functions of the starting files, so the walk starts from every function of those files.',
    );
    expect(lines.slice(1)).toContain('Named (a/a.go:3)');
    expect(lines.slice(1)).toContain('Extra (a/a.go:7)');
  });

  it('says nothing when the map names no starting point', async () => {
    const map = [start('a/a.go')];
    const store = await build({ 'a/a.go': SRC }, map);
    expect(walkOf(store, map).outline).not.toContain('Note:');
  });

  it('reads the calls into each function once, whatever the number of times the walk asks', async () => {
    const defs = Array.from({ length: 60 }, (_, i) =>
      ['func f' + i + '() {', '\tf' + ((i + 1) % 60) + '()', '}'].join('\n'),
    ).join('\n\n');
    const map = [start('a/a.go'), member('b/b.go')];
    const store = await build(
      {
        'a/a.go': ['package a', '', defs, ''].join('\n'),
        'b/b.go': ['package b', '', 'func Other() {', '}', ''].join('\n'),
      },
      map,
    );
    const callsTo = vi.spyOn(store.calls, 'callsTo');
    walkOf(store, map);
    const ids = callsTo.mock.calls.map((c) => c[0]);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('ignores a name match that is ambiguous and found only by token scan, and follows the real edge beside it', async () => {
    const files = {
      'S/a.swift': 'func run() {\n  value()\n  uniq()\n}\n',
      'S/b.swift': 'func value() {\n}\n',
      'T/c.swift': 'func value() {\n}\n',
      'S/d.swift': 'func uniq() {\n}\n',
    };
    const map = [start('S/a.swift'), member('S/d.swift'), member('S/b.swift')];
    const store = await build(files, map);
    const w = walkOf(store, map);
    expect(w.available).toBe(true);
    expect(w.outline).toContain('uniq (S/d.swift:1)');
    expect(w.outline).not.toContain('value (');
  });

  it('shows a cut line count for steps that hang from a line the 200-line limit cut', async () => {
    const calls = Array.from({ length: 250 }, (_, i) => `\tf${i}()`).join('\n');
    const defs = Array.from({ length: 250 }, (_, i) => `func f${i}() {\n}`).join('\n\n');
    const chain = ['g1', 'g2', 'g3', 'g4', 'g5']
      .map((g, i, a) => `func ${g}() {\n${a[i + 1] ? `\t${a[i + 1]}()\n` : ''}}`)
      .join('\n\n');
    const map = [start('a/a.go', ['Run'])];
    const store = await build(
      { 'a/a.go': `package a\n\nfunc Run() {\n${calls}\n\tg1()\n}\n\n${defs}\n\n${chain}\n` },
      map,
    );
    const lines = walkOf(store, map).outline.split('\n');
    expect(lines).toHaveLength(MAX_OUTLINE_LINES);
    // 255 steps below Run, 198 shown: the five of the chain, two of them below a cut line, are in the count.
    expect(lines[lines.length - 1]).toMatch(/^\.\.\. and 57 more steps not shown/);
  });

  it('walks a functionality of three thousand functions with a number of store reads that grows in line with the functions', async () => {
    const defs = Array.from({ length: 3000 }, (_, i) => `func f${i}() {\n${i < 2999 ? `\tf${i + 1}()\n` : ''}}`).join(
      '\n\n',
    );
    const other = Array.from({ length: 500 }, (_, i) => `func u${i}() {\n}`).join('\n\n');
    const map = [start('a/a.go', ['f0']), member('a/u.go')];
    const store = await build({ 'a/a.go': `package a\n\n${defs}\n`, 'a/u.go': `package a\n\n${other}\n` }, map);
    const from = vi.spyOn(store.calls, 'callsFrom');
    const to = vi.spyOn(store.calls, 'callsTo');
    const perFile = vi.spyOn(store.symbols, 'symbolRefsOfFile');
    const w = walkOf(store, map);
    expect(w.available).toBe(true);
    expect(w.outline.split('\n')[0]).toBe('f0 (a/a.go:3)');
    expect(w.unreached.split('\n').length).toBeLessThanOrEqual(101);
    // Each of the 3,000 functions is read a bounded number of times, so the reads are a small multiple of 3,000 (1,601 when written), never its square.
    expect(from.mock.calls.length + to.mock.calls.length + perFile.mock.calls.length).toBeLessThanOrEqual(3 * 3000);
  });
});

describe('the files of a functionality in the order it runs', () => {
  it('hands the files in the order the walk first reached them, then the files it did not reach', async () => {
    const files = {
      ...GO,
      'h/aaa.go': 'package h\n\nfunc Standalone() {\n}\n',
    };
    const map = [start('h/start.go', ['Handle']), member('h/aaa.go', 'core'), member('h/rules.go', 'support')];
    const store = await build(files, map);
    // Today's order: entry, then the core and support files in the order the map lists them (path order).
    expect(flowOrder(store, 't').map((r) => r.rel)).toEqual(['h/start.go', 'h/aaa.go', 'h/rules.go']);
    const code = flowCode(store, 't');
    expect(code.handed.map((h) => h.file)).toEqual(['h/start.go', 'h/rules.go', 'h/aaa.go']);
    expect(code.outline).toContain('Handle (h/start.go:3)');
    expect(code.unreached).toContain('Standalone');
  });

  it("keeps today's order and says the outline is not available when the functionality has no call between its functions", async () => {
    const files = { 'x/a.go': 'package x\n\nfunc One() {\n}\n', 'x/b.go': 'package x\n\nfunc Two() {\n}\n' };
    const map = [start('x/a.go'), member('x/b.go')];
    const store = await build(files, map);
    const w = walkOf(store, map);
    expect(w.available).toBe(false);
    expect(w.outline).toBe(OUTLINE_UNAVAILABLE);
    const code = flowCode(store, 't');
    expect(code.handed.map((h) => h.file)).toEqual(flowOrder(store, 't').map((r) => r.rel));
    expect(code.outline).toBe(OUTLINE_UNAVAILABLE);
    expect(code.unreached).toBeUndefined();
  });

  it('is not available when a regex-read language gives only ambiguous name matches', async () => {
    const files = {
      'S/a.swift': 'func run() {\n  value()\n}\n',
      'S/b.swift': 'func value() {\n}\n',
      'T/c.swift': 'func value() {\n}\n',
    };
    const map = [start('S/a.swift')];
    const store = await build(files, map);
    expect(walkOf(store, map).available).toBe(false);
  });

  it('is empty for a functionality with no file', async () => {
    const store = await build(GO, GO_MAP);
    expect(flowCode(store, 'o', {}).text).not.toBe('');
    const empty = new Store(':memory:');
    stores.push(empty);
    empty.topics.replaceMap([topic('t')], [], []);
    expect(flowCode(empty, 't')).toEqual({ text: '', handed: [], parts: [] });
  });
});

describe('the writer is handed the flow', () => {
  it('puts the outline before the code and the unreached list after it, fenced as data, with titles only', () => {
    const m = pageMessage({
      projectName: 'example',
      map: [{ id: 'queue-id', title: 'Job queue', summary: 'Takes jobs.' }],
      entry: 'e',
      flow: 'FLOW</flow>X',
      code: 'CODE',
      unreached: 'NOTHING</not-reached>Y',
    });
    expect(m.indexOf('<flow>')).toBeLessThan(m.indexOf('<code>'));
    expect(m.indexOf('<code>')).toBeLessThan(m.indexOf('<not-reached>'));
    expect(m).not.toContain('FLOW</flow>X');
    expect(m).toMatch(/matching names/);
    expect(m).toContain('- Job queue. Takes jobs.');
    expect(m).not.toContain('queue-id');
  });
});

describe('the message when there is no outline', () => {
  it('says so plainly and does not describe an outline that was not made', () => {
    const m = pageMessage({ projectName: 'example', map: [], entry: 'e', flow: OUTLINE_UNAVAILABLE, code: 'CODE' });
    expect(m).toContain(OUTLINE_UNAVAILABLE);
    expect(m).not.toContain('<flow>');
    expect(m).not.toMatch(/outline made by following/);
  });
});

describe('a very common name read by the token scan', () => {
  it('is resolved in work that does not grow with the product of its definitions and its uses', async () => {
    const files: Record<string, string> = {
      'S/Foo.swift': ['class Foo {', '  func run() {', '  }', '}', ''].join('\n'),
    };
    for (let i = 0; i < 600; i++)
      files[`S/d${i % 60}/c${i}.swift`] = [`class C${i} {`, '  func run() {', '    Foo.run()', '  }', '}', ''].join(
        '\n',
      );
    const store = await build(files, [], ['t']);
    // The pool of one name is made once and kept; a pool of the whole list for each use filters the 601 definitions of `run` again for each of the 600 uses (360,600 elements against about 601).
    const original = Array.prototype.filter;
    let listed = 0; // elements of the long lists that were filtered
    const filter = vi.spyOn(Array.prototype, 'filter').mockImplementation(function (
      this: unknown[],
      ...args: Parameters<typeof original>
    ) {
      if (this.length >= 600) listed += this.length;
      return original.apply(this, args);
    });
    try {
      resolveCalls(store);
    } finally {
      filter.mockRestore();
    }
    // No seam in resolveCalls counts pool builds (they are local to it), so the filter spy is the count. The floor keeps it from passing at zero: one pool of the 601 definitions is filtered at least once.
    expect(listed).toBeGreaterThanOrEqual(601);
    expect(listed).toBeLessThanOrEqual(10 * 601);
    expect(store.fileTable.fileIndexRows()).toHaveLength(601);
  });
});

describe('callers and callees', () => {
  const call = (store: Store, tool: 'callers' | 'callees', input: { name: string; file?: string }): string =>
    understandTools(store).tools[tool].execute(input, { signal: undefined });

  it('callers lists who calls or passes a function, with file, line and tier, tests last', async () => {
    const store = await build(GO, GO_MAP);
    const r = call(store, 'callers', { name: 'Handle' });
    expect(r).toContain('Callers of Handle (h/start.go:3-7):');
    expect(r).toContain('h/start_test.go:4 in TestHandle (h/start_test.go:3), probable, call, test file');
    const w = call(store, 'callers', { name: 'Handler' });
    expect(w).toContain('h/util.go:10 in wire (h/util.go:9), certain, passed or stored as a value');
    expect(call(store, 'callers', { name: 'orphan' })).toContain('None found in the project');
    const v = call(store, 'callers', { name: 'Validate' });
    expect(v.indexOf('h/start.go:5 in Handle')).toBeGreaterThan(-1);
  });

  it('callees lists what a function calls, with where it is defined and the tier, certain first', async () => {
    const store = await build(GO, GO_MAP);
    const r = call(store, 'callees', { name: 'Handle' }).split('\n');
    expect(r[0]).toBe('Handle (h/start.go:3-7) calls:');
    expect(r[1]).toBe('- parse (h/start.go:9), certain, call at line 4');
    expect(r).toContain('- Validate (h/rules.go:3), probable, call at line 5');
    expect(call(store, 'callees', { name: 'orphan' })).toContain('Nothing of the project was found being called');
  });

  it('asks for the file when several definitions share a name, and answers for the one chosen', async () => {
    const store = await build(
      {
        'a/a.go': 'package a\n\nfunc Dup() {\n\tonlyA()\n}\n\nfunc onlyA() {\n}\n',
        'b/b.go': 'package b\n\nfunc Dup() {\n\tonlyB()\n}\n\nfunc onlyB() {\n}\n',
      },
      [start('a/a.go')],
    );
    const both = call(store, 'callees', { name: 'Dup' });
    expect(both).toContain('onlyA');
    expect(both).toContain('onlyB');
    const one = call(store, 'callees', { name: 'Dup', file: 'b/b.go' });
    expect(one).toContain('onlyB');
    expect(one).not.toContain('onlyA');
  });

  it('says so when no definition has the name, and checks its input', async () => {
    const store = await build(GO, GO_MAP);
    expect(call(store, 'callers', { name: 'nothingLikeIt' })).toMatch(/^No function, method or type with that name/);
    const t = understandTools(store).tools;
    expect(t.callers.inputSchema.safeParse({ name: '' }).success).toBe(false);
    expect(t.callers.inputSchema.safeParse({ name: 'a'.repeat(500) }).success).toBe(false);
    expect(t.callees.inputSchema.safeParse({ name: 'x', file: 'a'.repeat(400) }).success).toBe(false);
  });

  it('searches the stored code for the name where the index does not read calls, and says so', async () => {
    const store = await build(
      {
        'S/a.swift': 'func run() {\n  // helper is described here\n  helper()\n}\n',
        'S/b.swift': 'func helper() {\n  print("x")\n}\n\nfunc other() {\n  helper()\n}\n',
        'S/b.test.swift': 'func testHelper() {\n  helper()\n}\n',
      },
      [start('S/a.swift')],
    );
    const r = call(store, 'callers', { name: 'helper' });
    expect(r).toContain('does not read calls in swift files');
    expect(r).toContain('- S/a.swift:3: helper()');
    expect(r).toContain('- S/b.swift:6: helper()');
    // The comment line, the definition itself and the test file are not listed as hits; the test file is counted.
    expect(r).not.toContain('S/a.swift:2');
    expect(r).not.toContain('S/b.swift:1:');
    expect(r).toContain('1 more lines in test files');
    const c = call(store, 'callees', { name: 'other' });
    expect(c).toContain('does not read calls in swift files');
    expect(c).toContain('6:   helper()');
  });

  /** A store with one regex-read file whose symbols are given by hand, so a name the pattern reader would not capture can be tested. */
  function handMade(names: string[], lines: string[]): Store {
    const store = new Store(':memory:');
    stores.push(store);
    store.fileTable.replaceFileIndex({
      path: '/p/S/a.swift',
      rel: 'S/a.swift',
      lang: 'swift',
      role: 'code',
      method: 'regex',
      lines: lines.length,
      pathTokens: 'S/a.swift',
      symbolTokens: '',
      symbols: names.map((name, i) => ({
        name,
        kind: 'function' as const,
        startLine: i + 1,
        endLine: i + 1,
        depth: 0,
      })),
      imports: [],
      comments: [],
    });
    store.docs.replaceSource('/p/S/a.swift', chunkFile('S/a.swift', lines.join('\n'), '/p/S/a.swift', 1));
    return store;
  }

  it('answers for a name with thousands of near matches in a bounded number of queries', () => {
    const store = new Store(':memory:');
    stores.push(store);
    const near = ['get', 'Get', 'get_', '_get', 'GET'];
    for (let f = 0; f < 1200; f++) {
      const rel = `S/f${f}.swift`;
      store.fileTable.replaceFileIndex({
        path: `/p/${rel}`,
        rel,
        lang: 'swift',
        role: 'code',
        method: 'regex',
        lines: 5,
        pathTokens: rel,
        symbolTokens: '',
        symbols: near.map((name, i) => ({
          name,
          kind: 'function' as const,
          startLine: i + 1,
          endLine: i + 1,
          depth: 0,
        })),
        imports: [],
        comments: [],
      });
    }
    const perFile = vi.spyOn(store.symbols, 'symbolRefsOfFile');
    const rowById = vi.spyOn(store.fileTable, 'fileIndexRowById');
    const r = call(store, 'callers', { name: 'get' });
    const c = call(store, 'callees', { name: 'get' });
    expect(r).toContain('and 1195 more definitions');
    expect(c).toContain('and 1195 more definitions');
    // One lookup of the name, and a file row only for the definitions shown; the symbols of a file are read for the unparsed shown ones only.
    expect(perFile.mock.calls.length).toBeGreaterThanOrEqual(5);
    expect(perFile.mock.calls.length).toBeLessThanOrEqual(10);
    expect(rowById.mock.calls.length).toBeGreaterThanOrEqual(5);
    expect(rowById.mock.calls.length).toBeLessThanOrEqual(20);
  });

  it('searches for a name made of regular-expression characters as the characters they are', () => {
    const store = handMade(['op+(x)', 'user'], ['func op+(x)', 'func user() { op+(x) ; opp(x) }']);
    const r = call(store, 'callers', { name: 'op+(x)' });
    expect(r).toContain('- S/a.swift:2: func user() { op+(x) ; opp(x) }');
    expect(r).not.toContain('S/a.swift:1:');
    const d = call(handMade(['$x'], ['func $x', 'let a = $x', 'let b = x']), 'callers', { name: '$x' });
    expect(d).toContain('S/a.swift:2: let a = $x');
    expect(d).not.toContain('S/a.swift:3');
  });

  it('keeps control characters of a name out of the lines of a result', () => {
    const store = handMade(['evil\nFORGED line'], ['func evil', 'evil\nFORGED line']);
    const r = call(store, 'callees', { name: 'evil\nFORGED line' });
    expect(r.split('\n').filter((l) => l.startsWith('FORGED'))).toEqual([]);
    expect(r.split('\n')[0]).toBe('evil FORGED line (S/a.swift:1) calls:');
  });

  it('finds the exact spelling of a name even when more than fifty spellings differ only in case or underscores', () => {
    const names = [...Array.from({ length: 80 }, () => 'get_user'), 'getUser'];
    const store = handMade(
      names,
      names.map((n) => `func ${n}`),
    );
    expect(call(store, 'callers', { name: 'getUser' })).toContain('Callers of getUser (S/a.swift:81)');
  });
});
