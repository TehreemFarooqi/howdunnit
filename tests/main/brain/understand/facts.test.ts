import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import type { FactKind } from '../../../../src/main/brain/model/fact';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { readFacts } from '../../../../src/main/brain/understand/facts';
import { matcher } from '../../../../src/main/brain/understand/facts/pattern';
import { FACT_KINDS, renderFacts } from '../../../../src/main/brain/understand/facts/render';
import { MAX_YAML_CHARS, readYaml, written } from '../../../../src/main/brain/understand/facts/yaml';
import { REGEX_BACKTRACK_CEILING_MS } from '../../../helpers/regex-ceiling';
import { SECRET_SHAPES } from '../../../helpers/secret-shapes';
import { tempDir } from '../../../helpers/temp';

const facts = (files: Record<string, string>, kind: FactKind) =>
  readFacts(Object.entries(files).map(([rel, text]) => ({ rel, text }))).facts.filter((f) => f.kind === kind);
const texts = (files: Record<string, string>, kind: FactKind): string[] => facts(files, kind).map((f) => f.text);

describe('command-line flags', () => {
  it('reads Go flags with their default, place and description', () => {
    const go = 'package main\n\nfunc a() {\n\tfs.Int("max-widgets", 25, "How many widgets are kept")\n}\n';
    expect(facts({ 'cmd/a.go': go }, 'flag')).toEqual([
      {
        kind: 'flag',
        name: '--max-widgets',
        text: 'Command-line flag --max-widgets: default 25. How many widgets are kept',
        rel: 'cmd/a.go',
        line: 4,
      },
    ]);
  });

  it('takes a default from a field only when one value is ever given to it', () => {
    const flag = 'fs.String("listen", cfg.Address, "Where it listens")\n';
    const given = (values: string[]) => ({
      'a.go': flag,
      'b.go': values.map((v) => `\tAddress: ${v},\n`).join(''),
    });
    expect(texts(given(['":8080"']), 'flag')[0]).toContain('default ":8080"');
    expect(texts(given(['":8080"', '":9090"']), 'flag')[0]).toContain('default comes from cfg.Address');
  });

  it('reads Python options', () => {
    const py = 'p.add_argument("--dry", action="store_true", help="Change nothing")\n';
    expect(texts({ 'tool.py': py }, 'flag')).toEqual(['Command-line option --dry: off unless given. Change nothing']);
  });
});

describe('environment settings', () => {
  it('names each file with its own value where the files do not agree', () => {
    const files = {
      'a.py': "x = os.getenv('HTTP_TIMEOUT', '30')\n",
      'b.py': "x = os.getenv('HTTP_TIMEOUT', '5')\n",
      'c.py': "x = os.getenv('HTTP_TIMEOUT')\n",
    };
    const [text] = texts(files, 'environment');
    expect(text).toMatch(/a\.py[^;,]*30/);
    expect(text).toMatch(/b\.py[^;,]*5/);
    expect(text).toMatch(/c\.py[^;,]*no fallback/);
  });

  it('compares what each file does, whatever stands between the quotes', () => {
    const files = {
      'a.py': 'x = os.getenv("WIDGET_PORT")\ny = os.getenv("WIDGET_PORT", "8080")\n',
      'b.py': 'x = os.getenv("WIDGET_PORT", 8080)\n',
    };
    expect(texts(files, 'environment')).toEqual([
      'Environment setting WIDGET_PORT: "8080" when it is not set; read in a.py, b.py',
    ]);
  });

  it('says what holds when a name is not set, and what a settings file sets it to', () => {
    const files = {
      'a.py': 'x = os.getenv("WIDGET_PORT", 8011)\ny = os.environ["WIDGET_HOST"]\n',
      'deploy/prod.env': 'WIDGET_PORT=9000\nWIDGET_UNREAD=1\n',
    };
    expect(texts(files, 'environment')).toEqual([
      'Environment setting WIDGET_PORT: 8011 when it is not set; deploy/prod.env sets it to 9000; read in a.py',
      'Environment setting WIDGET_HOST: no fallback in the code; read in a.py',
      'Environment setting WIDGET_UNREAD: deploy/prod.env sets it to 1; no other file of the project uses the name',
    ]);
  });
});

describe('switches, field defaults, settings, commands, images and versions', () => {
  it('reads a feature gate with what its stage means', () => {
    const go =
      'gate := featuregate.GlobalRegistry().MustRegister("widget.fast", featuregate.StageAlpha,\n' +
      '\tfeaturegate.WithRegisterDescription("x"))\n';
    expect(texts({ 'gates.go': go }, 'switch')[0]).toMatch(/widget\.fast: stage alpha, so it is off/);
  });

  it('reads the default marked on a resource field', () => {
    const go = 'type Spec struct {\n\t// +kubebuilder:default:=3\n\tReplicas int32 `json:"replicas,omitempty"`\n}\n';
    expect(facts({ 'api/v1/w.go': go }, 'field')).toMatchObject([{ rel: 'api/v1/w.go', line: 2 }]);
  });

  it('reads Makefile settings and documented targets, and npm scripts', () => {
    const files = {
      Makefile: 'IMG ?= widgets:dev\nbuild: ## Build it\n\tgo build\n',
      'package.json': '{ "scripts": { "test": "vitest" }, "engines": { "node": ">=24" } }\n',
    };
    expect(texts(files, 'setting')).toEqual(['Makefile setting IMG: default widgets:dev']);
    expect(texts(files, 'command')).toEqual(['make build: Build it', 'npm script test (package.json): vitest']);
    expect(texts(files, 'version')).toEqual(['package.json needs node >=24']);
  });

  it('reads what a container image is built from and starts, and the versions asked for', () => {
    const files = {
      Dockerfile: 'FROM golang:1.25\nUSER 65532\nENTRYPOINT ["/widget"]\n',
      'go.mod': 'module example.com/w\n\ngo 1.25.1\n',
    };
    expect(texts(files, 'image')).toEqual([
      'Container image Dockerfile: built from golang:1.25; runs as user 65532; starts ["/widget"]',
    ]);
    expect(texts(files, 'version')).toEqual(['Go version in go.mod: 1.25.1 (go.mod)']);
  });
});

describe('automated jobs and timers', () => {
  const workflow = [
    'name: CI',
    'on:',
    '  push:',
    '    branches: [main]',
    '  schedule:',
    "    - cron: '0 3 * * 1'",
    'jobs:',
    '  unit:',
    '    runs-on: ${{ matrix.os }}',
    '    strategy:',
    '      matrix:',
    '        os: [linux, mac]',
    '    steps:',
    '      - uses: actions/checkout@v4',
    '      - run: |',
    '          echo start',
    '          make test',
    '',
  ].join('\n');

  it('says what starts a job, what it runs on and what it runs', () => {
    expect(facts({ '.github/workflows/ci.yaml': workflow }, 'job')).toEqual([
      {
        kind: 'job',
        text: 'Automated job unit (.github/workflows/ci.yaml), on pushes to main, on a timer (0 3 * * 1 UTC); runs on linux, mac; its commands: make test',
        rel: '.github/workflows/ci.yaml',
        line: 8,
      },
    ]);
  });

  it('gives nothing for a workflow it cannot read', () => {
    const broken = 'on: push\njobs:\n  a:\n    steps:\n   bad: [\n';
    expect(facts({ '.github/workflows/x.yaml': broken }, 'job')).toEqual([]);
  });

  it('reads cron lines, recurrences and dependency updates', () => {
    const files = {
      'k8s/job.yaml': 'spec:\n  schedule: "*/5 * * * *"\n',
      'flow.json': '{ "recurrence": { "frequency": "Day", "interval": 2 } }\n',
      '.github/dependabot.yml':
        'version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /\n    schedule:\n      interval: weekly\n',
    };
    const found = texts(files, 'schedule');
    expect(found).toContain('Schedule in k8s/job.yaml: cron */5 * * * * (UTC unless the system says otherwise)');
    expect(found).toContain('Schedule in flow.json: every 2 days');
    expect(found).toContain('Dependabot keeps npm packages in / up to date, weekly');
  });

  it('reads a rhythm any settings file names', () => {
    const files = { 'alerts.yaml': 'rules:\n  - name: lag\n    frequency: 5m\n' };
    expect(texts(files, 'schedule')).toEqual(['Timing in alerts.yaml, lag (rules): frequency 5m']);
  });
});

describe('versions offered, commands that change nothing, names nothing uses', () => {
  const definition = [
    'kind: CustomResourceDefinition',
    'spec:',
    '  names:',
    '    kind: Widget',
    '  versions:',
    '  - additionalPrinterColumns: []',
    '    name: v1',
    '    served: true',
    '    storage: true',
    '',
  ].join('\n');

  it('names the version the code declares and the definition does not offer', () => {
    const files = {
      'api/v1/widget.go': 'type Widget struct {\n}\n',
      'api/v2alpha1/widget.go': 'type Widget struct {\n}\n',
      'config/crd/bases/widgets.yaml': definition,
    };
    const [text] = texts(files, 'offered');
    expect(text).toContain('offers version v1');
    expect(text).toContain('also declares Widget for v2alpha1');
  });

  it('reports a find-and-replace only when no line of its file matches', () => {
    const script = (pattern: string) => ({
      'bump.sh': `sed -i "s/${pattern}/x/" version.txt.sh\n`,
      'version.txt.sh': 'name = 1\nversion = 2\n',
    });
    expect(facts(script('^release = [0-9]*'), 'no-effect')).toMatchObject([{ rel: 'bump.sh', line: 1 }]);
    expect(texts(script('^version = [0-9]+$'), 'no-effect')).toHaveLength(1); // without -E a plus is a plus
    expect(texts(script('^version = [0-9]*$'), 'no-effect')).toEqual([]);
  });

  it('lists a function and a constant nothing refers to, and leaves out used ones', () => {
    const files = {
      'internal/a.go':
        'const staleLimit = 5\nconst usedLimit = 6\n\nfunc orphan() {}\nfunc used() int { return usedLimit }\n',
      'internal/b.go': 'var x = used()\n',
      'internal/b_test.go': 'func TestX() { orphan() }\n',
    };
    const found = texts(files, 'unused');
    expect(found).toHaveLength(2);
    expect(found[0]).toContain('function orphan');
    expect(found[0]).toContain('only tests');
    expect(found[1]).toContain('constant staleLimit');
  });

  it('does not take a comment for a use', () => {
    const files = {
      'internal/a.go': 'const staleLimit = 5\n',
      'internal/b.go': '// staleLimit is how old a widget may be\n/*\n * staleLimit\n */\n',
    };
    expect(texts(files, 'unused')).toHaveLength(1);
  });

  it.each([
    ['a whole comment', '/* why */ use(retryLimit)'],
    ['two whole comments', '/* why */ /* and */ use(retryLimit)'],
    ['the end of a block', '/*\n * why\n */ use(retryLimit)'],
    ['the end of a block without a star', '/* why\n   and */ use(retryLimit)'],
  ])('reads as code what follows %s on its line', (_what, lines) => {
    const files = { 'internal/a.go': 'const retryLimit = 5\n', 'internal/b.go': `${lines}\n` };
    expect(texts(files, 'unused')).toEqual([]);
  });

  it('takes a line that begins with a star for code where no comment block is open', () => {
    const files = {
      'internal/a.go':
        'const retryLimit = 5\n/* one line */\nvar files = "src/*.go"\nfunc Fill(out *int) {\n\t*out = retryLimit\n}\n',
    };
    expect(facts(files, 'unused').map((f) => f.name)).not.toContain('retryLimit');
  });

  it.each([
    ['a decorated function', { 'a.py': '@register\ndef orphan_job():\n    pass\n' }],
    ['a function the compiler is told about', { 'internal/a.go': '//export orphanJob\nfunc orphanJob() {}\n' }],
    ['main and init', { 'cmd/a.go': 'func main() {}\nfunc init() {}\n' }],
    ['what a library offers in Go', { 'pkg/a.go': 'const OrphanLimit = 5\nfunc OrphanJob() {}\n' }],
    ['a public constant', { 'Sources/a.swift': 'public let orphanLimit = 5\n' }],
  ])('leaves out %s', (_name, files: Record<string, string>) => {
    expect(texts(files, 'unused')).toEqual([]);
  });

  it('lists the same names where no one outside can reach them', () => {
    expect(texts({ 'internal/a.go': 'const OrphanLimit = 5\nfunc OrphanJob() {}\n' }, 'unused')).toHaveLength(2);
    expect(texts({ 'Sources/a.swift': 'private let orphanLimit = 5\n' }, 'unused')).toHaveLength(1);
  });

  it('lists a setting that is filled in and never read', () => {
    const files = {
      'internal/config.go': 'type Config struct {\n\tDeadOption bool\n\tLiveOption bool\n}\n',
      'internal/use.go': 'func f(c Config) { c.DeadOption = true; if c.LiveOption {} }\nvar _ = f\n',
    };
    const found = texts(files, 'unused');
    expect(found.some((t) => t.includes('DeadOption'))).toBe(true);
    expect(found.some((t) => t.includes('LiveOption'))).toBe(false);
  });
});

describe('a name that nothing uses', () => {
  it('carries what it is and its name beside its sentence', () => {
    expect(facts({ 'internal/a.go': 'package a\n\nconst staleLimit = 5\n' }, 'unused')).toMatchObject([
      { what: 'constant', name: 'staleLimit' },
    ]);
    const py = 'def _dead_helper(x):\n    return x\n';
    expect(facts({ 'a.py': py }, 'unused')).toMatchObject([{ what: 'function', name: '_dead_helper' }]);
    const settings = 'class AppSettings:\n    _retry_count: int\n';
    expect(facts({ 'settings.py': settings }, 'unused')).toMatchObject([{ what: 'setting', name: '_retry_count' }]);
  });

  it.each([
    ['a setting a framework reads', { 'shop/settings.py': 'SESSION_COOKIE_AGE = 3600\n' }],
    ['a field of a settings class', { 'settings.py': 'class AppSettings:\n    SESSION_COOKIE_AGE: int = 3600\n' }],
    ['a function a platform calls', { 'app.py': 'def lambda_handler(event, context):\n    return 1\n' }],
    ['a method the language calls', { 'a.py': 'def __getattr__(name):\n    return name\n' }],
    ['a method an engine calls', { 'P.cs': 'class P {\n  private void OnTriggerEnter(Collider c) {\n  }\n}\n' }],
    ['a C# constant others can read', { 'P.cs': 'class P {\n  public const int OrphanLimit = 5;\n}\n' }],
    ['a method serialisation calls', { 'P.java': 'class P {\n  private void readObject(Stream s) {}\n}\n' }],
    ['a function of a script a page may call', { 'web/app.js': 'function sendInvoice() {\n}\n' }],
    ['a constant of a script', { 'web/app.js': 'const TAX_RATE = 0.2;\n' }],
    ['a Kotlin constant with no access word', { 'a.kt': 'const val orphanLimit = 5\n' }],
    [
      'a member of a public Swift extension',
      { 'a.swift': 'public extension Cart {\n    static let orphanLimit = 5\n}\n' },
    ],
    [
      'a Swift name a protocol may call',
      { 'a.swift': 'struct K: PreferenceKey {\n    static func reduce(value: inout Int) {}\n}\n' },
    ],
    ['an internal Swift name', { 'a.swift': 'internal let orphanLimit = 5\n' }],
    ['a public field of a Swift setting', { 'a.swift': 'struct AppConfig {\n    public var orphanSpeed: Int\n}\n' }],
    ['a field a library offers', { 'pkg/config.go': 'type Config struct {\n\tDeadOption bool\n}\n' }],
  ])('is not said of %s', (_name, files: Record<string, string>) => {
    expect(texts(files, 'unused')).toEqual([]);
  });

  it.each([
    ['a module', { 'a.ts': 'import x from "y";\nfunction orphanJob() {}\nx();\n' }, 1],
    ['a module by require', { 'a.js': 'const x = require("y");\nconst TAX_RATE = 0.2;\nx();\n' }, 1],
    ['private Swift', { 'a.swift': 'private let orphanLimit = 5\nfileprivate func orphanJob() {}\n' }, 2],
    ['private Kotlin', { 'a.kt': 'private const val orphanLimit = 5\ninternal fun orphanJob() {}\n' }, 2],
    ['a private C# constant', { 'P.cs': 'class P {\n  private const int OrphanLimit = 5;\n}\n' }, 1],
    ['a private Java method', { 'P.java': 'class P {\n  private void orphanJob() {}\n}\n' }, 1],
    ['a command of Go', { 'cmd/a.go': 'const OrphanLimit = 5\n' }, 1],
  ])('is said of a name closed to %s', (_name, files: Record<string, string>, count) => {
    expect(texts(files, 'unused')).toHaveLength(count);
  });

  it('says what was looked at and nothing about the effect', () => {
    const files = {
      'internal/a.go': 'type Config struct {\n\tDeadOption bool\n}\nconst staleLimit = 5\n',
    };
    const found = texts(files, 'unused');
    expect(found).toHaveLength(2);
    for (const text of found) expect(text).not.toMatch(/no effect|changes nothing/);
  });
});

describe('a name that a file the index left out could use', () => {
  const found = (files: Record<string, string>, leftOut: string[]): string[] =>
    readFacts(
      Object.entries(files).map(([rel, text]) => ({ rel, text })),
      leftOut,
    )
      .facts.filter((f) => f.kind === 'unused')
      .map((f) => f.name!);
  const go = { 'internal/app/a.go': 'const staleLimit = 5\nconst OrphanLimit = 6\n' };

  it('in the same folder, or anywhere for what a whole module sees, is not listed', () => {
    expect(found(go, [])).toEqual(['staleLimit', 'OrphanLimit']);
    expect(found(go, ['internal/app/gen.go'])).toEqual([]);
    expect(found(go, ['other/gen.go'])).toEqual(['staleLimit']);
    expect(found(go, ['internal/app/gen.py'])).toEqual(['staleLimit', 'OrphanLimit']);
    expect(found({ 'a.py': 'def _helper():\n    pass\n' }, ['gen/b.py'])).toEqual([]);
  });

  it('below internal/ is listed unless the file left out could import it', () => {
    const nested = { 'svc/internal/app/a.go': 'const OrphanLimit = 6\n' };
    expect(found(nested, ['other/gen.go'])).toEqual(['OrphanLimit']);
    expect(found(nested, ['svcx/gen.go'])).toEqual(['OrphanLimit']);
    expect(found(nested, ['svc/gen.go'])).toEqual([]);
    expect(found(nested, ['svc/cmd/deep/gen.go'])).toEqual([]);
    // Two of them: the deeper one closes it further.
    const twice = { 'internal/a/internal/b.go': 'const OrphanLimit = 6\n' };
    expect(found(twice, ['internal/gen.go'])).toEqual(['OrphanLimit']);
    expect(found(twice, ['internal/a/gen.go'])).toEqual([]);
  });

  it('is listed all the same when it is closed to its own file', () => {
    const kotlin = { 'a.kt': 'private const val orphanLimit = 5\n' };
    expect(found(kotlin, ['gen.kt'])).toEqual(['orphanLimit']);
  });
});

describe('claims about what a limit left unseen', () => {
  const long = 'x = f(1)\n'.repeat(180_000);
  const env = { rel: 'a.env', text: 'MY_SETTING=1\n' };
  const decl = { rel: 'a.go', text: 'const limitValue = 5\n' };
  const unusedName = 'no other file of the project uses the name';
  const read = (...files: Array<{ rel: string; text: string }>) => {
    const out = readFacts(files);
    return { ...out, said: out.facts.map((f) => f.text).join('\n') };
  };

  it('are not made when a file in use is too large to read', () => {
    const out = read(decl, env, { rel: 'b.py', text: `use(limitValue, "MY_SETTING")\n${long}` });
    expect(out.facts.filter((f) => f.kind === 'unused')).toEqual([]);
    expect(out.said).toContain('MY_SETTING');
    expect(out.said).not.toContain(unusedName);
    expect(out.incomplete).toEqual(expect.arrayContaining(['unused', 'environment']));
  });

  it('call only code names unused when what is too large is a test', () => {
    const out = read(decl, env, { rel: 'tests/b.py', text: long });
    expect(out.said).toContain('limitValue');
    expect(out.said).not.toContain(unusedName);
    expect(out.incomplete).toEqual(['environment']);
  });

  it('about a name are not made when a line that may hold it was cut', () => {
    const out = read(env, { rel: 'run.sh', text: `echo ${'a'.repeat(4100)} $MY_SETTING\n` });
    expect(out.said).toContain('MY_SETTING');
    expect(out.said).not.toContain(unusedName);
    expect(out.incomplete).toContain('environment');
  });

  it('about a command are not made when a line of its target was cut', () => {
    const script = { rel: 's.sh', text: "sed -i 's/version: 1/version: 2/' data.txt\n" };
    const out = read(script, { rel: 'data.txt', text: `${'x'.repeat(4100)} version: 1\n` });
    expect(out.facts.filter((f) => f.kind === 'no-effect')).toEqual([]);
    expect(out.incomplete).toContain('no-effect');
  });
});

describe('what facts are read from', () => {
  const flag = 'fs.Int("max-widgets", 25, "u")\n';
  it.each([
    ['a test', 'pkg/a_test.go', flag],
    ['a file a tool wrote', 'pkg/a.go', `// Code generated by x. DO NOT EDIT.\n${flag}`],
  ])('takes nothing from %s', (_name, rel, text) => {
    expect(readFacts([{ rel, text }]).facts).toEqual([]);
  });

  it('takes nothing from a change log', () => {
    expect(readFacts([{ rel: '.chloggen/a.yaml', text: 'schedule: daily\n' }]).facts).toEqual([]);
  });

  it('lists the kinds in one order, and files as folders list them', () => {
    const make = 'A_SETTING ?= 1\n';
    const all = readFacts([
      { rel: 'b/Makefile', text: make },
      { rel: 'a/z/Makefile', text: make },
      { rel: 'a/Makefile', text: make },
      { rel: 'go.mod', text: 'go 1.25\n' },
      { rel: 'x.go', text: flag },
    ]).facts;
    const order = all.map((f) => FACT_KINDS.indexOf(f.kind));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(all.filter((f) => f.kind === 'setting').map((f) => f.rel)).toEqual([
      'a/Makefile',
      'a/z/Makefile',
      'b/Makefile',
    ]);
  });
});

describe('the rendered list', () => {
  const fact = { kind: 'command' as const, text: 'make a', rel: 'Makefile', line: 3 };

  it('puts each kind under one heading with the place of every fact', () => {
    const out = renderFacts([fact, { ...fact, text: 'make b', line: 4 }]).text;
    expect(out.match(/^### /gm)).toHaveLength(1);
    expect(out).toContain('- make a (Makefile, line 3)\n- make b (Makefile, line 4)');
  });

  it('keeps within its limit by ending the list', () => {
    const out = renderFacts(Array<typeof fact>(100).fill(fact), 200).text;
    expect(out.length).toBeLessThanOrEqual(200);
    expect(out.endsWith('(Makefile, line 3)')).toBe(true);
  });
});

describe('the reader of YAML', () => {
  const first = (text: string) => written(readYaml(text)?.[0]);

  it('reads nesting, lists, block texts, anchors and merge keys, and shows a number as the file writes it', () => {
    expect(first('a: &x\n  - on\n  - 1.30\nb: *x\nc: |\n  one\n  two\n')).toBe(
      "{'a': ['on', 1.30], 'b': ['on', 1.30], 'c': 'one\ntwo\n'}",
    );
    expect(first('a: [1, {b: "x y",\n   c: ~}]\n')).toBe("{'a': [1, {'b': 'x y', 'c': None}]}");
    expect(first('a: &a {x: 1}\nb:\n  <<: *a\n  y: 2\n')).toBe("{'a': {'x': 1}, 'b': {'x': 1, 'y': 2}}");
    expect(first('context: .\nsince: 2020-01-01\n')).toBe("{'context': '.', 'since': '2020-01-01'}");
    expect(first('a: "one\n  two"\n')).toBe("{'a': 'one two'}");
  });

  it('takes the last of a key that stands twice', () => {
    expect(first('a: 1\na: 2\n')).toBe("{'a': 2}");
  });

  it.each(['a: [1\n', 'a: {{ .Values.x }}\n', 'a: b: c\n', 'a:\n\tb: 1\n', 'a: *none\n', 'a: &a [*a]\n'])(
    'gives up on %j',
    (text) => {
      expect(readYaml(text)).toBeNull();
    },
  );

  const names = (name: string, times: number): string => `[${Array(times).fill(`*${name}`).join(', ')}]`;
  const nested = (times: number, levels: string): string =>
    [...levels].reduce((text, level, at) => `${text}${level}: &${level} ${names('abcd'[at], times)}\n`, 'a: &a []\n');

  it.each([
    ['300 names of 300 names of an empty list', nested(300, 'bc')],
    ['1,000 of 1,000', nested(1000, 'bc')],
    ['three levels of 200', nested(200, 'bcd')],
  ])('leaves %s unread as too large', (_what, text) => {
    const tooLarge = vi.fn();
    expect(readYaml(text, tooLarge)).toBeNull();
    expect(tooLarge).toHaveBeenCalled();
  });

  it('reads a block that 120 places share', () => {
    const uses = Array.from({ length: 120 }, (_, i) => `s${i}:\n  log: *x\n`).join('');
    const read = readYaml(`x: &x\n  driver: local\n${uses}`)?.[0] as Map<string, Map<string, Map<string, string>>>;
    expect(read.get('s119')?.get('log')?.get('driver')).toBe('local');
  });

  it('takes the last value kept under a name, and keeps a key written beside a merge', () => {
    expect(first('a: &n 1\nb: &n 2\nc: *n\n')).toBe("{'a': 1, 'b': 2, 'c': 2}");
    expect(first('a: &a {x: 1, y: 1}\nb:\n  y: 2\n  <<: *a\n')).toBe("{'a': {'x': 1, 'y': 1}, 'b': {'y': 2, 'x': 1}}");
    expect(first('a: &a {x: 1}\nb: &b {x: 2, y: 2}\nc:\n  <<: [*a, *b]\n')).toBe(
      "{'a': {'x': 1}, 'b': {'x': 2, 'y': 2}, 'c': {'x': 1, 'y': 2}}",
    );
    expect(readYaml('a: &a 1\nb:\n  <<: *a\n')).toBeNull();
  });

  it('leaves a file that is too long to read, and says so', () => {
    const tooLarge = vi.fn();
    expect(readYaml(`a: 1\n${'# x\n'.repeat(MAX_YAML_CHARS / 4)}`, tooLarge)).toBeNull();
    expect(tooLarge).toHaveBeenCalled();
  });

  const fill = (part: string): string => part.repeat(Math.floor(MAX_YAML_CHARS / part.length) - 8);
  const keys = `a: &a {${Array.from({ length: 2000 }, (_, i) => `k${i}: 1`).join(', ')}}\n`;
  it.each([
    ['names on lines of their own', `a: &a x\n${fill('- *a\n')}`],
    ['many anchors on one line', fill('&a ')],
    ['many tags on one line', fill('!t ')],
    ['lines no list closes', fill('- [}\n')],
    ['brackets never closed', fill('[')],
    ['dashes one inside the other', fill('- ')],
    ['one long list', `a: [${fill('1,')}]`],
    ['one large map merged often', keys + '- <<: *a\n'.repeat((MAX_YAML_CHARS - keys.length) / 11)],
    ['names behind many values', `v: [${fill('1,').slice(0, 6000)}]\na: &a []\nb: ${names('a', 700)}\n`],
  ])('reads a file of %s in time', (_what, text) => {
    const started = performance.now();
    readYaml(text);
    expect(performance.now() - started).toBeLessThan(REGEX_BACKTRACK_CEILING_MS);
  });
});

describe('matching a pattern taken from a project', () => {
  const matches = (pattern: string, text: string) => matcher(pattern)?.(text, { left: 1_000_000 });

  it.each([
    ['^ver = \\d+$', 'a\nver = 12\nb', true],
    ['^ver = \\d+$', 'ver = x', false],
    ['(a|b)c{2,3}[^x-z]', 'bccq', true],
    ['(?:ab)?d.f', 'd\nf', false],
  ])('%j against %j', (pattern, text, expected) => {
    expect(matches(pattern, text)).toBe(expected);
  });

  it('refuses what it cannot follow', () => {
    for (const pattern of ['\\1', '(?=a)', 'a{999}', '(', 'a'.repeat(500)]) expect(matcher(pattern)).toBeNull();
  });

  it('takes no longer for a pattern a backtracking matcher cannot finish, and stops at its budget', () => {
    const text = 'a'.repeat(100_000);
    const started = Date.now();
    expect(matcher('(a+)+(a|a)*b')?.(text, { left: 2_000_000 })).not.toBe(true);
    expect(Date.now() - started).toBeLessThan(REGEX_BACKTRACK_CEILING_MS);
    expect(matcher('b')?.(text, { left: 10 })).toBeNull();
  });
});

describe('lines made to stall a pattern', () => {
  const RUNS = [
    'a',
    ' ',
    '- ',
    '(',
    '"',
    "'",
    '[',
    'a.',
    'A_',
    '1 ',
    'x: ',
    'sed "s/',
    '\\',
    '*/ ',
    'on: [',
    '##',
    '= ',
  ];
  const HEADS = [
    '',
    'const x = ',
    'x: ',
    '  schedule: ',
    'getenv(',
    'mustMapEnv(',
    'f.String(',
    '"recurrence": {',
    'sed ',
  ];
  const NAMES = [
    'a.go',
    'a.py',
    'a.swift',
    'a.kt',
    'a.ts',
    'a.cs',
    'Makefile',
    '.github/workflows/a.yml',
    'a.yaml',
    'a.env',
    'Dockerfile',
    'a.sh',
  ];

  it.each(NAMES)(
    'reads %s in time',
    (rel) => {
      for (const run of RUNS) {
        // Lines as long as are kept whole, many of them: a single long line is cut to one of these.
        const line = run.repeat(Math.ceil(3_900 / run.length));
        const block = HEADS.map((head) => head + line).join('\n');
        const text = `${block}\n`.repeat(Math.ceil(300_000 / block.length));
        const started = Date.now();
        readFacts([{ rel, text }]);
        expect(Date.now() - started, JSON.stringify(run)).toBeLessThan(REGEX_BACKTRACK_CEILING_MS);
      }
    },
    120_000,
  );

  it('reads a workflow that names one long block in many places in time', () => {
    const jobs = Array.from({ length: 300 }, (_, i) => `  j${i}:\n    steps:\n${'      - run: *b\n'.repeat(20)}`);
    const text = `b: &b |\n${'  make abc\n'.repeat(60_000)}on: push\njobs:\n${jobs.join('')}`;
    const started = Date.now();
    readFacts([{ rel: '.github/workflows/a.yml', text }]);
    expect(Date.now() - started).toBeLessThan(REGEX_BACKTRACK_CEILING_MS);
  });

  it('reads a long YAML value that never closes, and one that closes late, in time', () => {
    const started = Date.now();
    readYaml(`a: [\n${'  "]",\n'.repeat(50_000)}`);
    readYaml(`a: [\n${'  "]",\n'.repeat(50_000)}]\n`);
    expect(Date.now() - started).toBeLessThan(REGEX_BACKTRACK_CEILING_MS);
  });
});

describe('the facts of a synced project', () => {
  const project = () => {
    const dir = tempDir('facts-');
    mkdirSync(join(dir, 'p'));
    writeFileSync(join(dir, 'p', 'Makefile'), 'A_SETTING ?= 1\n');
    writeFileSync(join(dir, 'p', 'README.md'), 'B_SETTING ?= 1\n');
    return dir;
  };
  const sync = async (dir: string) => {
    const dbPath = join(dir, 'index.db');
    await syncProject({ projectDir: join(dir, 'p'), dbPath, claudeDir: join(dir, 'c'), cursorDir: join(dir, 'u') });
    const store = new Store(dbPath);
    try {
      return store.facts.all().map((f) => f.text);
    } finally {
      store.close();
    }
  };

  it('are stored by the sync and follow the files', async () => {
    const dir = project();
    expect(await sync(dir)).toEqual(['Makefile setting A_SETTING: default 1']);
    writeFileSync(join(dir, 'p', 'Makefile'), 'A_SETTING ?= 2\n');
    expect(await sync(dir)).toEqual(['Makefile setting A_SETTING: default 2']);
  });

  it('give the line of a file that is stored in several pieces', async () => {
    const dir = project();
    const body = Array.from({ length: 200 }, (_, i) => `func f${i}() {\n\tprintln(${i})\n}\n`).join('\n');
    const go = `package main\n\n${body}\nfunc a() {\n\tfs.Int("max-widgets", 25, "u")\n}\n`;
    writeFileSync(join(dir, 'p', 'a.go'), go);
    await sync(dir);
    const store = new Store(join(dir, 'index.db'));
    try {
      expect(store.docs.docsOf(join(dir, 'p', 'a.go')).length).toBeGreaterThan(1);
      const flag = store.facts.all().find((f) => f.kind === 'flag');
      expect(flag?.line).toBe(go.split('\n').findIndex((l) => l.includes('max-widgets')) + 1);
    } finally {
      store.close();
    }
  });

  it('go when their file is removed', async () => {
    const dir = project();
    expect(await sync(dir)).toHaveLength(1);
    rmSync(join(dir, 'p', 'Makefile'));
    expect(await sync(dir)).toEqual([]);
  });

  it('hold no secret from lines shaped like facts', async () => {
    const dir = project();
    const { slackToken, npmToken, sendgridKey } = SECRET_SHAPES;
    writeFileSync(join(dir, 'p', 'Makefile'), `A_SETTING ?= ${npmToken}\nrun: ## Sends with ${sendgridKey}\n`);
    writeFileSync(join(dir, 'p', 'package.json'), `{ "scripts": { "post": "curl -H ${slackToken}" } }\n`);
    writeFileSync(join(dir, 'p', 'a.py'), `x = os.getenv("WIDGET_TOKEN", "${npmToken}")\n`);
    const found = (await sync(dir)).join('\n');
    expect(found).toContain('A_SETTING');
    for (const secret of [slackToken, npmToken, sendgridKey]) expect(found).not.toContain(secret);
  });

  it('hold no password that the code gives as a default', async () => {
    const dir = project();
    const word = ['blue', 'whales'].join('');
    const files = {
      Makefile: `DB_PASSWORD ?= ${word}\n`,
      'a.go': `package a\n\nfunc a() {\n\tfs.String("db-password", "${word}", "Opens the database")\n}\n`,
      'a.py': `x = os.environ.get("DB_PASSWORD", "${word}")\np.add_argument("--password", default="${word}")\n`,
      'a.ts': `export const p = process.env.SMTP_PASSWORD ?? '${word}';\n`,
      Dockerfile: `FROM alpine\nENV DB_PASSWORD ${word}\nCMD ["run", "--password=${word}"]\n`,
      'values.yaml': `db_pass: ${word}\nJWT_SECRET: ${word}\n`,
    };
    for (const [rel, text] of Object.entries(files)) writeFileSync(join(dir, 'p', rel), text);
    const found = (await sync(dir)).join('\n');
    for (const name of ['--db-password', '--password', 'DB_PASSWORD', 'SMTP_PASSWORD']) expect(found).toContain(name);
    expect(found).not.toContain(word);
  });

  it('are read again when a file the index leaves out appears', async () => {
    const dir = project();
    mkdirSync(join(dir, 'p', 'internal'));
    writeFileSync(join(dir, 'p', 'internal', 'a.go'), 'package a\n\nconst staleLimit = 5\n');
    const unusedNow = async () => (await sync(dir)).filter((text) => text.includes('staleLimit'));
    expect(await unusedNow()).toHaveLength(1);
    writeFileSync(
      join(dir, 'p', 'internal', 'gen.go'),
      '// Code generated by x. DO NOT EDIT.\npackage a\n\nvar v = staleLimit\n',
    );
    expect(await unusedNow()).toEqual([]);
  });

  it('are left empty, with only an error code logged, when they cannot be read', async () => {
    const dir = project();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const broken = vi.spyOn(Store.prototype, 'atomically').mockImplementation(() => {
      throw Object.assign(new Error('secret path'), { code: 'EFAKE' });
    });
    try {
      expect(await sync(dir)).toEqual([]);
      expect(warn.mock.calls.flat().join(' ')).toContain('EFAKE');
      expect(warn.mock.calls.flat().join(' ')).not.toContain('secret path');
    } finally {
      broken.mockRestore();
      warn.mockRestore();
    }
  });
});
