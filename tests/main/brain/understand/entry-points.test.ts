import { afterEach, describe, expect, it } from 'vitest';
import { chunkFile } from '../../../../src/main/brain/index/chunks';
import { resolveCalls } from '../../../../src/main/brain/index/calls';
import { extractFacts } from '../../../../src/main/brain/index/facts';
import { Store } from '../../../../src/main/brain/index/store';
import { PASSED_AS_VALUE } from '../../../../src/main/brain/understand/flow-walk';
import {
  MAX_START_POINTS,
  ONLY_TESTS,
  callEntryPoints,
  renderEntryPoints,
} from '../../../../src/main/brain/understand/entry-points';
import { buildMapDigest } from '../../../../src/main/brain/understand/map-digest';

// The planner is shown where things start in the code, found from the call edges: functions that no non-test code calls and that call
// other project code, and functions handed to a framework as values, each with how much code it reaches.

const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
});

async function build(files: Record<string, string>): Promise<Store> {
  const store = new Store(':memory:');
  stores.push(store);
  for (const [rel, src] of Object.entries(files)) {
    const facts = await extractFacts(rel, src);
    store.fileTable.replaceFileIndex({
      path: `/p/${rel}`,
      rel,
      lang: facts.lang,
      role: facts.role,
      method: facts.method,
      lines: src.split('\n').length,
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
  return store;
}

const FILES = {
  'cmd/main.go':
    'package main\n\nfunc main() {\n\tRun()\n\twire()\n}\n\nfunc wire() {\n\tregister(Handle)\n}\n\nfunc register(f func()) {\n}\n',
  'svc/run.go':
    'package svc\n\nfunc Run() {\n\tstep1()\n\tstep2()\n}\n\nfunc step1() {\n\tleaf()\n}\n\nfunc step2() {\n\tleaf()\n}\n\nfunc leaf() {\n}\n',
  'svc/handle.go': 'package svc\n\nfunc Handle() {\n\tleaf()\n}\n',
  'svc/lonely.go': 'package svc\n\nfunc Lonely() {\n}\n\nfunc Tiny() {\n\tLonely()\n}\n',
  'svc/run_test.go': 'package svc\n\nfunc TestRun() {\n\tRun()\n\tTested()\n}\n\nfunc Tested() {\n\tleaf()\n}\n',
  'examples/demo/main.go': 'package main\n\nfunc Demo() {\n\tRun()\n\tleaf()\n}\n',
};

describe('the entry points found from the call edges', () => {
  it('lists functions no non-test code calls, and functions handed to a framework, with what each reaches', async () => {
    const store = await build(FILES);
    const found = callEntryPoints(store);
    const names = found.map((e) => e.name);
    expect(names).toContain('main');
    expect(names).toContain('Handle');
    // Called by other code, so not a place where things start.
    for (const n of ['Run', 'step1', 'step2', 'leaf', 'wire', 'Lonely']) expect(names, n).not.toContain(n);
    // Nothing calls it, and it calls code.
    expect(names).toContain('Tiny');
    // Never from a test file or from a folder of examples.
    expect(names).not.toContain('TestRun');
    expect(names).not.toContain('Tested');
    expect(names).not.toContain('Demo');
    const main = found.find((e) => e.name === 'main')!;
    expect(main).toMatchObject({ rel: 'cmd/main.go', line: 3, registered: false });
    // main reaches Run, wire, register, step1, step2, leaf and Handle (Handle is passed as a value): seven functions besides itself.
    expect(main.reach.functions).toBe(7);
    expect(main.reach.files).toBe(3);
    expect(main.reach.lines).toBeGreaterThan(10);
    const handle = found.find((e) => e.name === 'Handle')!;
    expect(handle.registered).toBe(true);
    expect(handle.reach.functions).toBe(1);
  });

  it('ranks by how much code each reaches, largest first', async () => {
    const store = await build(FILES);
    const found = callEntryPoints(store);
    const sizes = found.map((e) => e.reach.lines);
    expect([...sizes].sort((a, b) => b - a)).toEqual(sizes);
    expect(found[0].name).toBe('main');
  });

  it('shows at most forty, and counts reach once per function even through a cycle', async () => {
    const files: Record<string, string> = {
      'a/loop.go': 'package a\n\nfunc One() {\n\tTwo()\n}\n\nfunc Two() {\n\tOne()\n\tbase()\n}\n\nfunc base() {\n}\n',
    };
    for (let i = 0; i < 50; i++) files[`a/e${i}.go`] = `package a\n\nfunc Entry${i}() {\n\tbase()\n}\n`;
    const store = await build(files);
    const found = callEntryPoints(store);
    expect(found).toHaveLength(MAX_START_POINTS);
    // One and Two call each other, so neither is a starting point.
    expect(found.some((e) => e.name === 'One' || e.name === 'Two')).toBe(false);
  });

  it('is empty when the index holds no call between functions', async () => {
    const store = await build({ 'a/a.go': 'package a\n\nfunc One() {\n}\n\nfunc Two() {\n}\n' });
    expect(callEntryPoints(store)).toEqual([]);
    expect(renderEntryPoints([])).toMatch(/no calls/i);
  });

  it('writes one line each with file, line and the size reached, on one line whatever the names hold', async () => {
    const store = await build(FILES);
    const text = renderEntryPoints(callEntryPoints(store));
    expect(text).toContain('main (cmd/main.go:3): reaches 7 functions');
    expect(text).toMatch(/Handle \(svc\/handle\.go:3\): reaches 1 function.*; /);
    expect(text).toContain(`; ${PASSED_AS_VALUE}`);
    expect(text.split('\n').every((l) => !/\p{Cc}/u.test(l))).toBe(true);
  });

  it('labels a function only tests call, ranks it below real entries, and leaves one nothing calls unlabelled', async () => {
    const store = await build({
      'svc/real.go': 'package svc\n\nfunc Real() {\n\tleaf()\n}\n\nfunc leaf() {\n}\n',
      'svc/helper.go':
        'package svc\n\nfunc Helper() {\n\tleaf()\n\tleaf()\n\tleaf()\n\tleaf()\n\tleaf()\n\tleaf()\n}\n',
      'svc/orphan.go': 'package svc\n\nfunc Orphan() {\n\tleaf()\n}\n',
      'svc/helper_test.go': 'package svc\n\nfunc TestHelper() {\n\tHelper()\n}\n',
    });
    const found = callEntryPoints(store);
    expect(found.find((e) => e.name === 'Helper')!.onlyTests).toBe(true);
    expect(found.find((e) => e.name === 'Orphan')!.onlyTests).toBe(false);
    expect(found.find((e) => e.name === 'Real')!.onlyTests).toBe(false);
    expect(found[found.length - 1].name).toBe('Helper');
    const text = renderEntryPoints(found);
    expect(text).toMatch(new RegExp(String.raw`^Helper \(svc/helper\.go:3\): .*; ${ONLY_TESTS}$`, 'm'));
    expect(text).toContain(`; ${ONLY_TESTS}`);
    expect(text).not.toMatch(/Orphan .*(only tests|passed as a value)/);
  });

  it('is part of the digest the planner reads, after the entry points', async () => {
    const store = await build(FILES);
    const d = buildMapDigest(store);
    const at = d.text.indexOf('## Where things start in the code');
    expect(at).toBeGreaterThan(d.text.indexOf('## Entry points'));
    expect(at).toBeLessThan(d.text.indexOf('## Directories'));
    expect(d.text.slice(at)).toContain('main (cmd/main.go:3)');
    expect(d.callStarts.map((e) => e.name)).toContain('main');
  });
});
