import { describe, expect, it } from 'vitest';
import {
  batching,
  makeBatches,
  splitBatch,
  type BatchFile,
} from '../../../../src/main/brain/understand/sentences/batches';
import { isReadable, readReply } from '../../../../src/main/brain/understand/sentences/read-reply';
import { REGEX_BACKTRACK_CEILING_MS } from '../../../helpers/regex-ceiling';

const file = (rel: string, lines: number, kind: BatchFile['kind'] = 'code'): BatchFile => ({
  rel,
  kind,
  text: Array.from({ length: lines }, (_, i) => `value_${i} = compute(${i}) # ${rel}`).join('\n'),
});

/** The numbered lines each file has in the batches, in order. */
function sent(batches: Array<{ files: string[]; text: string }>): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const batch of batches) {
    let rel = '';
    for (const line of batch.text.split('\n')) {
      const head = /^=== file (\d+): (.+)$/.exec(line);
      if (head) {
        rel = head[2];
        expect(batch.files[Number(head[1]) - 1]).toBe(rel);
        out.set(rel, out.get(rel) ?? []);
      } else if (line) out.get(rel)!.push(Number(line.split(' ')[0]));
    }
  }
  return out;
}

describe('the batches of a reading', () => {
  it('can be split into one batch per file, each file as it stood and numbered 1', () => {
    const files = [file('a.py', 40), file('b.py', 40), file('c.py', 40)];
    const [batch] = makeBatches(files).batches;
    const parts = splitBatch(batch!);
    expect(parts.map((p) => p.files)).toEqual([['a.py'], ['b.py'], ['c.py']]);
    expect(parts.map((p) => p.shown)).toEqual(batch!.shown.map((s) => [s]));
    // The same as a batch of that file alone.
    expect(parts).toEqual(files.map((f) => makeBatches([f]).batches[0]));
  });

  it('hold every line of every file once, splitting a long file at lines', () => {
    const files = [file('a.py', 40), file('b.py', 4000), file('c.py', 40), file('examples/d.py', 3)];
    const { batches, passed } = makeBatches(files, 10_000);
    expect(passed).toEqual([]);
    expect(batches.length).toBeGreaterThan(10);
    const lines = sent(batches);
    for (const f of files)
      expect(lines.get(f.rel), f.rel).toEqual(Array.from({ length: f.text.split('\n').length }, (_, i) => i + 1));
    for (const batch of batches) expect(batch.text.length).toBeLessThan(10_000 + 4_000);
  });

  it('say which lines of each file they show', () => {
    const { batches } = makeBatches([file('a.py', 40), file('b.py', 400)], 6_000);
    const seen = sent(batches.slice(0, 1));
    expect(batches.length).toBeGreaterThan(1);
    for (const batch of batches) {
      const lines = sent([batch]);
      expect(batch.shown).toEqual(
        batch.files.map((rel) => ({ first: lines.get(rel)![0], last: lines.get(rel)!.at(-1) })),
      );
    }
    expect(batches[1].shown[0].first).toBeGreaterThan(seen.get('b.py')!.at(-1)!);
  });

  it('count the empty lines and closing brackets left out after a line as shown with it', () => {
    const body = Array.from({ length: 400 }, (_, i) => `f${i}() {\n  return ${i};\n}\n`).join('\n');
    const { batches } = makeBatches(
      [
        { rel: 'a.ts', kind: 'code', text: 'function a() {\n  return 1;\n}\n\n' },
        { rel: 'b.ts', kind: 'code', text: body },
      ],
      5_000,
    );
    expect(batches.length).toBeGreaterThan(1);
    const shown = batches.flatMap((batch) => batch.files.map((rel, i) => ({ rel, ...batch.shown[i] })));
    expect(shown[0]).toEqual({ rel: 'a.ts', first: 1, last: 3 });
    const parts = shown.filter((s) => s.rel === 'b.ts');
    parts.slice(1).forEach((part, i) => expect(part.first).toBe(parts[i].last + 1));
    expect(parts.at(-1)!.last).toBe(body.trimEnd().split('\n').length);
  });

  it('keep the numbers the lines have in the file, leaving out empty lines and closing brackets', () => {
    const { batches } = makeBatches([{ rel: 'a.ts', kind: 'code', text: 'f({\n\n  x: 1,\n});\n\tdone()\n' }]);
    expect(batches[0].text).toContain('1 f({\n3   x: 1,\n5  done()');
  });

  it.each([
    ['an old folder', [file('old/a.py', 3), file('dashboards/b.py', 3)]],
    ['a JSON schema', [{ rel: 'a.schema.json', kind: 'config' as const, text: '{ "$schema": "x" }' }]],
    ['a settings file too large to say anything', [file('a.yaml', 5000, 'config')]],
    ['a file with nothing to number', [{ rel: 'a.ts', kind: 'code' as const, text: '\n}\n' }]],
  ])('name what they pass over: %s', (_name, files) => {
    const { batches, passed } = makeBatches(files);
    expect(batches).toEqual([]);
    expect(passed).toEqual(files.map((f) => f.rel));
  });

  it('read three of the settings files of one name that a tool writes by the dozen', () => {
    const files = Array.from({ length: 40 }, (_, i) => file(`d${i}/kustomization.yaml`, 60, 'config'));
    const { batches, passed } = makeBatches(files);
    expect(sent(batches).size).toBe(3);
    expect(passed).toHaveLength(37);
  });
});

describe('the reply to a batch', () => {
  const names = ['a.go', 'b.go'];
  const says = 'The queue keeps five entries';
  const whole = { first: 1, last: 100 };
  const both = { files: names, shown: [whole, whole] };
  const only = { files: ['a.go'], shown: [whole] };

  it.each([
    `2 3-4 | ${says} | how long is it | where is it set`,
    `file 2 3-4 | ${says} | how long is it | where is it set`,
    `2 | 3-4 | ${says} | how long is it | where is it set`,
    `2: 3-4 | ${says} | how long is it | where is it set`,
    `- **2** 3–4 | ${says} | how long is it | where is it set`,
    `=== file 2: b.go\n3-4 | ${says} | how long is it | where is it set`,
    `## 2\nlines 3-4 | ${says} | how long is it | where is it set`,
  ])('is read in the form %j', (reply) => {
    expect(readReply(reply, both)).toEqual({
      places: [{ rel: 'b.go', l0: 3, l1: 4, says, asks: ['how long is it', 'where is it set'] }],
      bad: 0,
    });
  });

  it('takes a line with no file as the only file of the batch', () => {
    expect(readReply(`7 | ${says}`, only).places).toEqual([{ rel: 'a.go', l0: 7, l1: 7, says, asks: [] }]);
  });

  it('keeps a place only within the lines of its file that the batch showed', () => {
    const places = ['10-20', '12', '9-12', '12-21', '15-12', '0', '10000000000000000-3', '9'.repeat(400)];
    const reply = places.map((at) => `1 ${at} | ${says}`).join('\n');
    const out = readReply(reply, { files: ['a.go'], shown: [{ first: 10, last: 20 }] });
    expect(out.places.map((p) => [p.l0, p.l1])).toEqual([
      [10, 20],
      [12, 12],
    ]);
    expect(out.bad).toBe(6);
  });

  it('keeps a place that ends with the closing bracket of the last function in its file', () => {
    const { batches } = makeBatches([
      { rel: 'a.go', kind: 'code', text: 'package a\n\nfunc Wait() int {\n\treturn 15\n}\n' },
      { rel: 'b.go', kind: 'code', text: 'package b\n\nfunc Try() int {\n\treturn 3\n}\n' },
    ]);
    const reply = '1 3-5 | It waits 15 seconds. | How long does it wait?\n2 3-5 | It tries three times. | How often?';
    const out = readReply(reply, batches[0]);
    expect(out.bad).toBe(0);
    expect(out.places.map((p) => [p.rel, p.l0, p.l1])).toEqual([
      ['a.go', 3, 5],
      ['b.go', 3, 5],
    ]);
  });

  it('counts the lines it cannot read', () => {
    const reply = `1 1 | ${says}\nHere are the lines:\n9 1-2 | ${says}\n1 1 | short\n1 1 | |\n\n`;
    expect(readReply(reply, both)).toMatchObject({ bad: 4, places: [{ rel: 'a.go' }] });
  });

  it('is kept only when it gave a place and nearly all of its lines were read', () => {
    const place = { rel: 'a', l0: 1, l1: 1, says, asks: [] };
    expect(isReadable({ places: [], bad: 0 })).toBe(false);
    expect(isReadable({ places: Array(4).fill(place), bad: 1 })).toBe(true);
    expect(isReadable({ places: Array(4).fill(place), bad: 2 })).toBe(false);
  });

  it('is read in time whatever its lines look like', () => {
    const long = [' ', '1', '.a', '1 ', ', 1', '-', '|', '='].flatMap((run) => {
      const line = run.repeat(Math.ceil(100_000 / run.length));
      return [`1${line}`, `1 ${line}x`, `file 1 2 ${line}`, `1 1-2 | ${line}`];
    });
    const started = Date.now();
    readReply(long.join('\n'), both);
    expect(Date.now() - started).toBeLessThan(REGEX_BACKTRACK_CEILING_MS);
  });
});

describe('the size of a batch', () => {
  it('is counted in bytes, so that text in other letters stays within it', () => {
    const lines = Array.from({ length: 400 }, (_, i) => `value_${i} = "${'\u00e9\u3042\u{1F4E6}'.repeat(30)}"`);
    const { batches } = makeBatches([{ rel: 'a.py', kind: 'code', text: lines.join('\n') }], 20_000);
    expect(batches.length).toBeGreaterThan(1);
    for (const batch of batches) expect(Buffer.byteLength(batch.text)).toBeLessThanOrEqual(20_200);
    expect(sent(batches).get('a.py')).toHaveLength(400);
  });
});

describe('a path that would break its heading', () => {
  it.each([['\n'], ['\r'], ['\u2028'], ['\u0085']])('is passed over (%j)', (mark) => {
    const rel = `a${mark}=== file 9: b.py`;
    const { batches, passed } = makeBatches([file(rel, 3), file('c.py', 3)]);
    expect(passed).toEqual([rel]);
    expect(batches.flatMap((b) => b.files)).toEqual(['c.py']);
    expect(batches[0].text).not.toContain('file 9');
  });
});

describe('batches made in slices', () => {
  it('pauses among many files and ends with the same batches', () => {
    const files: BatchFile[] = Array.from({ length: 1_200 }, (_, i) => ({
      rel: `f${i}.ts`,
      kind: 'code',
      text: 'x()',
    }));
    const steps = batching(files);
    let pauses = 0;
    let step = steps.next();
    for (; !step.done; step = steps.next()) pauses++;
    expect(pauses).toBeGreaterThan(1);
    expect(step.value).toEqual(makeBatches(files));
  });
});
