import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { FactRepo } from '../../../../src/main/brain/index/store/facts';
import { FileRepo } from '../../../../src/main/brain/index/store/files';
import type { FactKind } from '../../../../src/main/brain/model/fact';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { readFacts, sourceOf } from '../../../../src/main/brain/understand/facts';
import { flags } from '../../../../src/main/brain/understand/facts/flags';
import { imagesAndVersions } from '../../../../src/main/brain/understand/facts/images';
import { jobs } from '../../../../src/main/brain/understand/facts/jobs';
import { noEffect } from '../../../../src/main/brain/understand/facts/no-effect';
import { offered } from '../../../../src/main/brain/understand/facts/offered';
import { timers } from '../../../../src/main/brain/understand/facts/schedules';
import { settings } from '../../../../src/main/brain/understand/facts/settings';
import { unused } from '../../../../src/main/brain/understand/facts/unused';
import { matcher } from '../../../../src/main/brain/understand/facts/pattern';
import { incompleteFacts, refreshFacts } from '../../../../src/main/brain/understand/facts/refresh';
import { renderFacts } from '../../../../src/main/brain/understand/facts/render';
import { readYaml } from '../../../../src/main/brain/understand/facts/yaml';
import { REGEX_BACKTRACK_CEILING_MS } from '../../../helpers/regex-ceiling';
import { tempDir } from '../../../helpers/temp';

const read = (files: Record<string, string>) => readFacts(Object.entries(files).map(([rel, text]) => ({ rel, text })));
const texts = (files: Record<string, string>, kind: FactKind): string[] =>
  read(files)
    .facts.filter((f) => f.kind === kind)
    .map((f) => f.text);
const MAKE = { Makefile: 'A_SETTING ?= 1\n' };
const kept = 'Makefile setting A_SETTING: default 1';

const lines = (count: number, line: (i: number) => string): string =>
  Array.from({ length: count }, (_, i) => line(i)).join('');

describe('a YAML file that unfolds to far more than it holds', () => {
  const merges = `a: &a\n${lines(500, (i) => `  k${i}: 1\n`)}${lines(500, (i) => `b${i}:\n  <<: *a\n`)}`;
  const nested = `a0: &a0\n${'  - x\n'.repeat(9)}${lines(8, (i) => `a${i + 1}: &a${i + 1}\n${`  - *a${i}\n`.repeat(9)}`)}`;
  const repeated = `b: &b |\n${'  make abc\n'.repeat(2000)}${lines(100, (i) => `run${i}: *b\n`)}`;

  it.each([
    ['maps merged again and again', merges],
    ['names that stand for names', nested],
    ['one long text named many times', repeated],
  ])('is refused: %s', (_name, text) => {
    expect(readYaml(text)).toBeNull();
  });

  it('still reads a file that names a block a few times', () => {
    expect(readYaml('a: &a\n  x: 1\nb:\n  <<: *a\nc: *a\n')).not.toBeNull();
  });

  it('says that its kind of fact is not complete, and keeps the other facts', () => {
    const workflow = `${repeated}on: push\njobs:\n  j:\n    steps:\n      - run: x\n`;
    const out = read({ ...MAKE, '.github/workflows/a.yml': workflow });
    expect(out.facts.map((f) => f.text)).toEqual([kept]);
    expect(out.incomplete).toContain('job');
  });
});

describe('a pattern that costs more than it shows', () => {
  it('is refused when it takes too long to build', () => {
    expect(matcher('(){20}{20}{20}{20}{20}')).toBeNull();
  });

  it('is charged for the size of a class', () => {
    const cls = `[${Array.from({ length: 180 }, (_, i) => String.fromCharCode(0x100 + i)).join('')}]`;
    expect(matcher(cls)?.('a'.repeat(1000), { left: 10_000 })).toBeNull();
    expect(matcher('[xyz]')?.('a'.repeat(1000), { left: 10_000 })).toBe(false);
  });
});

describe('many names looked up in one file', () => {
  it('does not search the whole file once for each npm script', () => {
    const scripts = Array.from({ length: 400 }, (_, i) => `    "s${i}": "run ${i}"`).join(',\n');
    const pkg = `{\n  "scripts": {\n${scripts}\n  }\n}\n`;
    const includes = String.prototype.includes;
    let calls = 0;
    String.prototype.includes = function (...args) {
      calls++;
      return includes.apply(this, args);
    };
    let found: ReturnType<typeof read>;
    try {
      found = read({ 'package.json': pkg });
    } finally {
      String.prototype.includes = includes;
    }
    expect(found.facts.filter((f) => f.kind === 'command').map((f) => f.line)).toEqual(
      Array.from({ length: 400 }, (_, i) => i + 3),
    );
    expect(calls).toBeLessThan(5000);
  });

  it('takes no more dependency updates than a real file holds, and says so', () => {
    const file = (n: number, pad = '') =>
      `updates:\n${lines(n, (i) => `  - package-ecosystem: npm\n    directory: /d${i}\n`)}${pad}`;
    const many = read({ '.github/dependabot.yml': file(600) });
    expect(many.facts.filter((f) => f.kind === 'schedule')).toHaveLength(500);
    expect(many.incomplete).toContain('schedule');
    const big = read({ '.github/dependabot.yml': file(2, `# ${'x'.repeat(100)}\n`.repeat(4100)) });
    expect(big.facts).toEqual([]);
    expect(big.incomplete).toContain('schedule');
  });
});

describe('expressions that must not go back and forth over a line', () => {
  const many = (line: string) => `${line}\n`.repeat(Math.ceil(1_000_000 / (line.length + 1)));
  const spaces = ' '.repeat(3900);

  it.each([
    ['a.swift', `let abc: ${spaces}`],
    ['a.py', `    abc: ${spaces}`],
  ])('reads a typed name with no value in %s', (rel, line) => {
    const started = Date.now();
    read({ [rel]: many(line) });
    expect(Date.now() - started).toBeLessThan(REGEX_BACKTRACK_CEILING_MS);
  });

  it.each([
    ['a.go', `const abc =${spaces}\u2028`],
    ['a.cs', `const int abc =${spaces}\u2028`],
    ['a.swift', `struct ${'a'.repeat(3900)}\u2028`],
    ['a.py', `    abc :${spaces}=\u2028`],
    ['Makefile', `a: ## ${spaces}\u2028`],
    ['a.py', `${'mustMapEnv'.repeat(390)}`],
  ])('reads %s with a character a dot does not match, or a repeated name', (rel, line) => {
    const started = Date.now();
    read({ [rel]: many(line) });
    expect(Date.now() - started).toBeLessThan(REGEX_BACKTRACK_CEILING_MS);
  });
});

describe('a value of the wrong kind', () => {
  const odd = '{"toString":1,"valueOf":1}';
  // Over many lines: a single long line is cut before it is parsed.
  const deep = `${'[\n'.repeat(50_000)}${']\n'.repeat(50_000)}`;

  it.each([
    ['how often a schedule runs', `{"recurrence":{"frequency":${odd}}}`],
    ['the interval of a schedule', `{"recurrence":{"frequency":"Day","interval":${odd}}}`],
    ['the start of a schedule', `{"recurrence":{"frequency":"Day","startTime":${odd},"timeZone":${odd}}}`],
    ['a deeply nested schedule', `{"recurrence":{"frequency":"Day","schedule":${deep}}}`],
  ])('keeps the other facts: %s', (_name, json) => {
    expect(texts({ ...MAKE, 'flow.json': json }, 'setting')).toEqual([kept]);
  });

  it.each([
    ['a script', `{"scripts":{"a":${deep},"b":"vitest"}}`],
    ['an engine', `{"engines":{"a":${deep},"node":"24"}}`],
    ['a script that is an object', `{"scripts":{"a":${odd},"b":"vitest"}}`],
  ])('leaves out only %s', (_name, json) => {
    const out = read({ ...MAKE, 'package.json': json }).facts.map((f) => f.text);
    expect(out).toContain(kept);
    expect(out.some((t) => t.startsWith('npm script a '))).toBe(false);
    expect(out.length).toBeGreaterThan(1);
  });
});

describe('a file with a line that was cut', () => {
  const declares = 'const staleLimit = 5\ntype Config struct {\n\tDeadOption bool\n}\n';
  const long = `var x = f(${' '.repeat(4100)}staleLimit, DeadOption)\n`;

  it('leaves no name called unused, and says that the list is not complete', () => {
    expect(texts({ 'internal/config.go': declares }, 'unused')).toHaveLength(2);
    const out = read({ ...MAKE, 'internal/config.go': declares, 'internal/b.go': long });
    expect(out.facts.filter((f) => f.kind === 'unused')).toEqual([]);
    expect(out.incomplete).toContain('unused');
  });

  it('counts the mark the index leaves on a cut line', () => {
    const stored = `var x = f(${' '.repeat(3990)} [line cut]\n`;
    expect(texts({ 'internal/config.go': declares, 'internal/b.go': stored }, 'unused')).toEqual([]);
  });

  it('is not held against a test', () => {
    expect(texts({ 'internal/config.go': declares, 'internal/b_test.go': long }, 'unused')).toHaveLength(2);
  });
});

describe('a file left out for its size', () => {
  const env = { 'deploy/app.env': 'PARCEL_SPEED=4\n' };
  const large = `${'x = 1\n'.repeat(300_000)}os.environ["PARCEL_SPEED"]\n`;

  it.each(['app/big.py', 'tests/test_big.py', 'gen/schema.pb.go'])(
    'may use any environment name, also when it is %s',
    (rel) => {
      const out = read({ ...env, [rel]: rel.endsWith('.go') ? `// Code generated. DO NOT EDIT.\n${large}` : large });
      expect(out.incomplete).toContain('environment');
      expect(out.facts.map((f) => f.text).join('\n')).not.toContain('no other file of the project uses the name');
    },
  );

  it('leaves names to be called unused when only files in use can use them', () => {
    expect(read({ ...env, 'tests/test_big.py': large }).incomplete).not.toContain('unused');
  });
});

describe('what counts as a test', () => {
  it.each(['deploy/latest/Makefile', 'contest/Makefile'])('%s is not one', (rel) => {
    expect(texts({ [rel]: 'A_SETTING ?= 1\n' }, 'setting')).toEqual([kept]);
  });

  it.each(['testenv/Makefile', 'conformance/a.go', 'pkg/testutil.go', 'WidgetTest/Makefile'])('%s is one', (rel) => {
    expect(
      read({ [rel]: rel.endsWith('.go') ? 'fs.Int("max-widgets", 25, "u")\n' : 'A_SETTING ?= 1\n' }).facts,
    ).toEqual([]);
  });
});

describe('lists that are not complete', () => {
  it('names the jobs when a workflow holds more than are read', () => {
    const jobs = `on: push\njobs:\n${lines(301, (i) => `  j${i}:\n    steps:\n      - run: x\n`)}`;
    expect(read({ '.github/workflows/a.yml': jobs }).incomplete).toEqual(['job']);
  });

  it('names the timers when a file holds more than are read', () => {
    const timers = `l:\n${lines(501, () => '  - frequency: 5m\n')}`;
    expect(read({ 'a.yaml': timers }).incomplete).toEqual(['schedule']);
  });

  it.each([
    ['more quotes than are tried', `sed ${'"x" '.repeat(9)}'s/abc/y/' t.sh`],
    ['a pattern that cannot be followed', "sed 's/\\(a\\)\\1/y/' t.sh"],
    ['a line too long to read', `sed 's/abc/y/' t.sh ${'#'.repeat(2100)}`],
  ])('names the commands that change nothing: %s', (_name, line) => {
    expect(read({ 'b.sh': `${line}\n`, 't.sh': 'abc\n' }).incomplete).toEqual(['no-effect']);
  });

  it('names the commands that change nothing when matching ran out of its budget', () => {
    const files = {
      't.sh': `${'a'.repeat(1999)}\n`.repeat(140),
      'b.sh': `${"sed -E 's/(a|a)*(a|a)*b/x/' t.sh"}\n`.repeat(100),
    };
    expect(read(files).incomplete).toEqual(['no-effect']);
  });

  it('names nothing when everything was read', () => {
    expect(read({ ...MAKE, 'b.sh': "sed 's/abc/y/' t.sh\n", 't.sh': 'abc\n' }).incomplete).toEqual([]);
  });

  it('names the kinds that no longer fit the rendered list', () => {
    const fact = (kind: FactKind) => ({ kind, text: 'x'.repeat(50), rel: 'a', line: 1 });
    const out = renderFacts([fact('flag'), fact('job'), fact('job'), fact('image')], 150);
    expect(out.incomplete).toEqual(['job', 'image']);
    expect(out.text.length).toBeLessThanOrEqual(150);
    expect(renderFacts([fact('flag')]).incomplete).toEqual([]);
  });

  it('keeps each fact to its line, whatever its path or names hold', () => {
    const fact = { kind: 'flag' as const, text: 'x in a\n### b.py', rel: 'c\u2028## d.py', line: 1 };
    const lines = renderFacts([fact]).text.split(/[\n\u2028]/);
    expect(lines).toHaveLength(2);
  });

  it('counts the room of the rendered list in bytes', () => {
    const fact = { kind: 'flag' as const, text: '\u3042'.repeat(50), rel: 'a', line: 1 };
    const out = renderFacts([fact, fact], 250);
    expect(Buffer.byteLength(out.text)).toBeLessThanOrEqual(250);
    expect(out.incomplete).toEqual(['flag']);
  });
});

describe('reading the facts after a sync', () => {
  const sync = async (files: Record<string, string>) => {
    const dir = tempDir('facts-');
    mkdirSync(join(dir, 'p'));
    for (const [rel, text] of Object.entries(files)) writeFileSync(join(dir, 'p', rel), text);
    const dbPath = join(dir, 'index.db');
    const run = () =>
      syncProject({ projectDir: join(dir, 'p'), dbPath, claudeDir: join(dir, 'c'), cursorDir: join(dir, 'u') });
    await run();
    return { dir, dbPath, run };
  };
  const using = <T>(dbPath: string, work: (store: Store) => T): T => {
    const store = new Store(dbPath);
    try {
      return work(store);
    } finally {
      store.close();
    }
  };

  it('asks for the content hashes once, not once for each file', async () => {
    const { dbPath } = await sync({ Makefile: 'A_SETTING ?= 1\n', 'a.go': 'package a\n' });
    const one = vi.spyOn(FileRepo.prototype, 'fileHash');
    try {
      using(dbPath, refreshFacts);
      expect(one).not.toHaveBeenCalled();
    } finally {
      one.mockRestore();
    }
  });

  it('keeps which lists are not complete', async () => {
    const workflow = `on: push\njobs:\n${lines(301, (i) => `  j${i}:\n    steps:\n      - run: x\n`)}`;
    const { dir, dbPath, run } = await sync({ 'a.yml': 'x: 1\n' });
    mkdirSync(join(dir, 'p', '.github', 'workflows'), { recursive: true });
    writeFileSync(join(dir, 'p', '.github', 'workflows', 'a.yml'), workflow);
    await run();
    expect(using(dbPath, incompleteFacts)).toEqual(['job']);
  });

  it('never fails, also when the database refuses the empty list', async () => {
    const { dbPath } = await sync({ Makefile: 'A_SETTING ?= 1\n' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const refused = vi.spyOn(FactRepo.prototype, 'replaceAll').mockImplementation(() => {
      throw Object.assign(new Error('busy'), { code: 'SQLITE_BUSY' });
    });
    try {
      using(dbPath, (store) => {
        store.meta.delete('facts-of');
        expect(() => refreshFacts(store)).not.toThrow();
      });
    } finally {
      refused.mockRestore();
      warn.mockRestore();
    }
  });
});

describe('the text of a fact', () => {
  const source = (rel: string, text: string) => sourceOf({ rel, text });
  const long = 'w'.repeat(2000);
  const many = (count: number, line: (i: number) => string) => Array.from({ length: count }, (_, i) => line(i));
  const branches = many(200, (i) => `      - branch-number-${i}\n`).join('');
  const workflow = `on:\n  push:\n    branches:\n${branches}jobs:\n  a:\n    steps:\n      - run: make\n`;

  it.each<[string, () => Array<{ text: string }>]>([
    ['an automated job', () => jobs([source('.github/workflows/a.yml', workflow)], new Set())],
    ['a flag', () => flags([source('a.go', `fs.Int("${long}", 1, "u")\n`)])],
    [
      'the versions a package needs',
      () => settings([source('package.json', `{"engines":{\n${many(200, (i) => `"n${i}": "1"`).join(',\n')}}}\n`)]),
    ],
    ['a container image', () => imagesAndVersions([source('Dockerfile', 'FROM golang:1.25\n'.repeat(100))])],
    [
      'a timer',
      () =>
        timers(
          [source('a.yaml', `t:\n${many(100, (i) => `  triggerAt${i}: daily\n`).join('')}`)],
          new Set(),
          new Set(),
        ),
    ],
    ['a name nothing uses', () => unused([source('internal/a.go', `func ${long}() {}\n`)], new Set())],
    [
      'the versions a resource is offered in',
      () =>
        offered([
          source(`${long}/v2/widget.go`, 'type Widget struct {\n}\n'),
          source(
            'bases/w.yaml',
            'kind: CustomResourceDefinition\n    kind: Widget\n    name: v1\n    served: true\n    storage: true\n',
          ),
        ]),
    ],
    [
      'a command that changes nothing',
      () => noEffect([source(`${long}/b.sh`, "sed 's/abc/y/' t.sh\n"), source(`${long}/t.sh`, 'x\n')], new Set()),
    ],
  ])('is at its final length from the start: %s', (_name, rows) => {
    const found = rows();
    expect(found).toHaveLength(1);
    expect(found[0].text.length).toBeLessThanOrEqual(520);
  });
});
