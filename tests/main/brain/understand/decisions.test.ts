import { describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { retrieve } from '../../../../src/main/brain/retrieve/retrieve';
import {
  decisionsOutput,
  emptyDrops,
  normaliseQuote,
  parseDecisions,
  recomputeStatuses,
  renderDecision,
  validateDecision,
  validateDecisions,
  type Decision,
  type RawDecision,
} from '../../../../src/main/brain/understand/decisions';
import type { Episode } from '../../../../src/main/brain/model/episode';
import type { NewDoc } from '../../../../src/main/brain/types';
import { CODE_GONE_NOTE, NO_REASON } from '../../../../src/main/brain/understand/decisions/render';
import { OFF_BRANCH_NOTE } from '../../../../src/main/brain/index/commit-branch';
import { decisionRecord as decision } from '../../../helpers/decision-mining';

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const T = Date.UTC(2026, 0, 10, 12, 0, 0);
const DAY = 86_400_000;

const episode = (refs: Record<string, string>, over: Partial<Episode> = {}): Episode => ({
  id: `commit:${SHA}`,
  kind: 'commit',
  ts: T,
  signal: 5,
  text: '',
  refs,
  hash: 'h',
  files: [],
  ...over,
});

const raw = (over: Partial<RawDecision> = {}): RawDecision => ({
  title: 'Use SQLite for the queue',
  statement: 'The queue uses SQLite instead of Redis.',
  reason: 'It ships with Node.',
  reasonQuote: 'because it ships with Node',
  alternatives: ['Redis'],
  kind: 'architecture',
  anchors: ['src/queue.ts'],
  evidence: [{ ref: 'commit:a1b2c3d', quote: 'We chose SQLite instead of Redis' }],
  replaces: null,
  ...over,
});

const REFS = { 'commit:a1b2c3d': 'Switch the queue\n\nWe chose SQLite instead of Redis because it ships with Node.' };

describe('parseDecisions', () => {
  const body = { decisions: [raw({ title: 'T1' })] };
  it('reads a bare object', () => {
    const r = parseDecisions(JSON.stringify(body));
    expect(r.malformed).toBe(false);
    expect(r.records).toHaveLength(1);
    expect(r.records[0].title).toBe('T1');
  });
  it('reads a fenced block', () => {
    const r = parseDecisions(`Here you go:\n\`\`\`json\n${JSON.stringify(body, null, 2)}\n\`\`\`\n`);
    expect(r).toMatchObject({ malformed: false });
    expect(r.records).toHaveLength(1);
  });
  it('tolerates prose before and after, and braces in strings', () => {
    const tricky = { decisions: [raw({ statement: 'Use {braces} and "quotes" freely' })] };
    const r = parseDecisions(`Sure {not json}. ${JSON.stringify(tricky)} Hope that helps {really}.`);
    expect(r.malformed).toBe(false);
    expect(r.records[0].statement).toBe('Use {braces} and "quotes" freely');
  });
  it('fills defaults and skips an item that does not fit', () => {
    const r = parseDecisions(
      JSON.stringify({ decisions: [{ title: 'only', statement: 's', evidence: [] }, { nonsense: true }] }),
    );
    expect(r.malformed).toBe(false);
    expect(r.records).toHaveLength(1);
    expect(r.records[0]).toMatchObject({
      reason: '',
      alternatives: [],
      anchors: [],
      replaces: null,
      kind: 'behaviour',
    });
  });
  it('accepts an empty list', () => {
    expect(parseDecisions('{"decisions": []}')).toEqual({ records: [], malformed: false });
  });
  it('reports garbage as malformed without throwing', () => {
    for (const t of ['', 'no json here', '{"decisions": [', '{{{{', '{"other": 1}', '[1,2]', '{'.repeat(5000)]) {
      expect(parseDecisions(t), t.slice(0, 20)).toEqual({ records: [], malformed: true });
    }
  });
  it('exports a schema for the same shape', () => {
    expect(decisionsOutput.safeParse(body).success).toBe(true);
    expect(decisionsOutput.safeParse({ decisions: [{ title: 1 }] }).success).toBe(false);
  });
});

describe('validateDecisions (redact, then validate)', () => {
  const secret = ['sk-ant-api03-', 'a'.repeat(40), '-', 'b'.repeat(40)].join('');
  it('redacts every stored field before it is clipped, so a secret at a cap boundary cannot survive in part', async () => {
    const pad = (n: number): string => 'x'.repeat(n - 1) + ' ';
    const r = raw({
      title: pad(110) + secret,
      statement: `SQLite instead of Redis ${pad(350)}${secret}`,
      reason: `It ships with Node. ${pad(560)}${secret}`,
      alternatives: [pad(190) + secret],
      anchors: [pad(190) + secret],
      replaces: pad(110) + secret,
    });
    const [d] = await validateDecisions([r], episode(REFS), 'm');
    const stored = JSON.stringify(d);
    expect(stored).not.toContain('sk-ant');
    expect(stored).not.toContain('a'.repeat(10));
    expect(d.reason).toContain('[REDACTED');
  });
  it('redacts a secret in an evidence quote that matches its source', async () => {
    const refs = { 'commit:a1b2c3d': `We kept the token ${secret} in the config.` };
    const [d] = await validateDecisions(
      [
        raw({
          statement: 'The token stays in the config.',
          reason: 'The token stays in the config.',
          reasonQuote: 'in the config.',
          evidence: [{ ref: 'commit:a1b2c3d', quote: `the token ${secret} in the config` }],
        }),
      ],
      episode(refs),
      'm',
    );
    expect(JSON.stringify(d)).not.toContain('sk-ant');
  });
  it('keeps clean records unchanged and drops invalid ones', async () => {
    const out = await validateDecisions([raw(), raw({ title: 'No proof', evidence: [] })], episode(REFS), 'm');
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual(validateDecision(raw(), episode(REFS), 'm'));
  });
});

describe('validateDecision', () => {
  it('keeps an exact quote and gives the id from the episode and the lower-cased title', () => {
    const d = validateDecision(raw(), episode(REFS), 'model-x')!;
    // The kept reason's quote is stored with the record; it touches the evidence quote, so the two are one item.
    expect(d.evidence).toEqual([
      { ref: 'commit:a1b2c3d', quote: 'We chose SQLite instead of Redis because it ships with Node' },
    ]);
    expect(d).toMatchObject({
      episode: `commit:${SHA}`,
      status: 'unknown',
      decidedAt: T,
      supersededBy: null,
      replaces: null,
      model: 'model-x',
      kind: 'architecture',
    });
    expect(d.id).toMatch(/^[0-9a-f]{12}$/);
    const same = validateDecision(raw({ title: 'USE SQLITE FOR THE QUEUE' }), episode(REFS), 'm')!;
    expect(same.id).toBe(d.id);
    expect(validateDecision(raw({ title: 'Another' }), episode(REFS), 'm')!.id).not.toBe(d.id);
    expect(validateDecision(raw(), episode(REFS, { id: 'commit:other' }), 'm')!.id).not.toBe(d.id);
  });
  it('keeps a quote with different spacing and curly quotes', () => {
    const refs = { 'exchange:s#u1': 'He said "don\'t   use\nRedis" and meant it.' };
    const d = validateDecision(
      raw({
        statement: 'Redis is not used.',
        evidence: [{ ref: 'exchange:s#u1', quote: 'said “don’t use Redis” and' }],
      }),
      episode(refs),
      'm',
    );
    expect(d?.evidence).toHaveLength(1);
  });
  it('drops a paraphrased quote', () => {
    expect(
      validateDecision(
        raw({ evidence: [{ ref: 'commit:a1b2c3d', quote: 'We selected SQLite over Redis' }] }),
        episode(REFS),
        'm',
      ),
    ).toBeNull();
  });
  it('does not let normalising make unrelated text match', () => {
    expect(normaliseQuote('a  b\n c')).toBe('a b c');
    expect(
      validateDecision(
        raw({ evidence: [{ ref: 'commit:a1b2c3d', quote: 'WeChoseSQLiteInsteadOfRedis' }] }),
        episode(REFS),
        'm',
      ),
    ).toBeNull();
  });
  it('drops a ref that is not in the episode, and keeps the evidence that is', () => {
    const d = validateDecision(
      raw({
        statement: 'It ships with Node.',
        evidence: [
          { ref: 'commit:ffffff0', quote: 'We chose SQLite instead of Redis' },
          { ref: 'commit:a1b2c3d', quote: 'because it ships with Node' },
        ],
      }),
      episode(REFS),
      'm',
    )!;
    expect(d.evidence.map((e) => e.ref)).toEqual(['commit:a1b2c3d']);
    expect(
      validateDecision(
        raw({ evidence: [{ ref: 'toString', quote: 'We chose SQLite instead of Redis' }] }),
        episode(REFS),
        'm',
      ),
    ).toBeNull();
  });
  it('drops an 8-character quote', () => {
    expect(
      validateDecision(raw({ evidence: [{ ref: 'commit:a1b2c3d', quote: 'SQLite i' }] }), episode(REFS), 'm'),
    ).toBeNull();
    expect(
      validateDecision(raw({ evidence: [{ ref: 'commit:a1b2c3d', quote: 'SQLite instead' }] }), episode(REFS), 'm'),
    ).not.toBeNull();
  });
  it('does not pass a statement with no content words', () => {
    const drops = emptyDrops();
    expect(validateDecision(raw({ statement: 'It is what it was.' }), episode(REFS), 'm', drops)).toBeNull();
    expect(drops.notStated).toBe(1);
  });
  it('returns null for a record with no evidence left', () => {
    expect(validateDecision(raw({ evidence: [] }), episode(REFS), 'm')).toBeNull();
  });
  it('drops a record whose statement has no sentence end inside its limit, and the reason alone when it has none', () => {
    const drops = emptyDrops();
    expect(
      validateDecision(raw({ statement: 'SQLite instead of Redis '.repeat(30) }), episode(REFS), 'm', drops),
    ).toBeNull();
    expect(drops.notStated).toBe(1);
    const d = validateDecision(raw({ reason: 'r '.repeat(500) }), episode(REFS), 'm');
    expect(d?.reason ?? '').toBe('');
  });

  it('caps title, statement, reason and alternatives', () => {
    const d = validateDecision(
      raw({
        title: 't'.repeat(300),
        statement: 'SQLite is used instead of Redis. '.repeat(30),
        reason: 'The reason is stated in a sentence. '.repeat(40),
        alternatives: Array.from({ length: 8 }, () => `Redis ${'a'.repeat(500)}`),
        kind: 'nonsense',
      }),
      episode(REFS),
      'm',
    )!;
    expect(d.title.length).toBeLessThanOrEqual(120);
    expect(d.statement.length).toBeLessThanOrEqual(400);
    expect(d.reason.length).toBeLessThanOrEqual(600);
    expect(d.statement.endsWith('.')).toBe(true);
    expect(d.reason === '' || d.reason.endsWith('.')).toBe(true);
    expect(d.alternatives).toHaveLength(5);
    expect(d.alternatives.every((a) => a.length <= 200)).toBe(true);
    expect(d.kind).toBe('behaviour');
  });
});

// A project with the files, symbols and code a record can be anchored to.
function project(): Store {
  const store = new Store(':memory:');
  add(store, 'src/queue.ts', ['claimJob'], 'export function claimJob() { return "visibility timeout"; }');
  return store;
}
function add(store: Store, rel: string, symbols: string[], text: string): void {
  const path = `/p/${rel}`;
  store.fileTable.replaceFileIndex({
    path,
    rel,
    lang: 'ts',
    role: 'code',
    method: 'x',
    lines: 10,
    pathTokens: rel,
    symbolTokens: symbols.join(' '),
    symbols: symbols.map((name) => ({ name, kind: 'function', startLine: 1, endLine: 5, depth: 0 })),
    imports: [],
  });
  store.docs.replaceSource(path, [{ kind: 'code', source: path, locator: 'L1-10', ts: T, text }]);
}
function remove(store: Store, rel: string): void {
  store.docs.deleteSource(`/p/${rel}`);
  store.fileTable.deleteFileIndex(`/p/${rel}`);
}
const gitState = new WeakMap<Store, { docs: NewDoc[]; files: Array<{ sha: string; path: string }> }>();
function commit(store: Store, sha: string, ts: number, files: string[], message = 'a change'): void {
  const st = gitState.get(store) ?? { docs: [], files: [] };
  st.docs = [
    ...st.docs.filter((d) => d.locator !== sha),
    { kind: 'commit', source: 'git', locator: sha, ts, text: `Commit ${sha.slice(0, 7)} (2026-01-10): ${message}` },
  ];
  st.files = [...st.files.filter((f) => f.sha !== sha), ...files.map((path) => ({ sha, path }))];
  gitState.set(store, st);
  store.docs.replaceSource('git', st.docs, st.files);
}
function put(store: Store, d: Decision, files: string[] = []): void {
  store.decisions.putDecisions({ id: d.episode, hash: `h-${d.id}`, files }, [d]);
}
const status = (store: Store, id: string): string | undefined => store.decisions.get(id)?.status;
/** A record whose evidence is a conversation only (a committed change that names nothing in the code is not-found, not proposed). */
const talked = (over: Partial<Decision> = {}): Decision =>
  decision({ evidence: [{ ref: 'exchange:s1#u0', quote: 'we should add a planner' }], ...over });
function addTalk(store: Store): void {
  store.history.replaceExchanges('/h/s1.jsonl', 's1', [
    {
      seq: 0,
      ts: T,
      userLocator: 's1#u0',
      replyLocator: 's1#r0',
      userText: 'we should add a planner',
      replyText: 'ok',
      progressText: '',
      flags: [],
    },
  ]);
}

describe('status rules', () => {
  // One record in a project of its own: what its anchors say about whether the code still holds the choice.
  interface Case {
    /** Evidence is a conversation only (a committed change that names nothing in the code is not-found, not proposed). */
    talk?: boolean;
    /** Files the record's commit touched; the commit is left out when this is null. */
    touched?: string[] | null;
    /** The conversation exists in the history, as it must for a record that is pruned. */
    talkIndexed?: boolean;
    prune?: boolean;
    /** Runs before the record is stored, and after it is stored. */
    before?: (store: Store) => void;
    after?: (store: Store) => void;
  }
  const seenThenDeleted = (store: Store, rel: string, alsoIndex: boolean): void => {
    add(store, rel, [], 'export const seen = 1;');
    store.files.putRepoFile(
      { path: `/p/${rel}`, kind: 'repo', size: 1, mtimeMs: 1, present: true, info: '{}' },
      rel,
      'h',
    );
    store.files.clearChanges([rel]);
    store.docs.deleteSource(`/p/${rel}`);
    store.files.removeRepoFile(`/p/${rel}`);
    if (alsoIndex) store.fileTable.deleteFileIndex(`/p/${rel}`);
    expect(store.files.pendingChanges().some((c) => c.rel === rel && c.change === 'deleted')).toBe(true);
  };
  const withUserFile = (store: Store): void =>
    add(store, 'src/user.ts', ['id', 'url', 'state', 'mode', 'props'], 'const id = 1;');
  const withClockFile = (store: Store): void =>
    add(store, 'src/clock.ts', ['nowStamp'], 'export function nowStamp() {}');
  const withMakefile = (store: Store): void => add(store, 'src/Makefile', [], 'all:');
  const SPACED = 'Billing Pipeline';
  // The extensions of documents, spreadsheets, archives and images: an anchor that ends in one is no anchor at all.
  const DOCUMENT_EXTENSIONS = [
    'md',
    'txt',
    'pdf',
    'doc',
    'docx',
    'xls',
    'xlsx',
    'ppt',
    'pptx',
    'csv',
    'zip',
    'png',
    'jpg',
    'jpeg',
    'gif',
    'svg',
  ];
  // Kinds of file the indexer reads: an anchor of one counts even when the index does not hold it.
  const INDEXED_KINDS = [
    'pom.xml',
    'api/svc.proto',
    'infra/main.tf',
    'build/run.bat',
    'app/App.csproj',
    'api/schema.graphql',
    'config/tsconfig.jsonc',
  ];
  const DOTTED = [
    'user.id',
    'cfg.url',
    'this.state',
    'opts.mode',
    'this.props',
    'Node.js',
    'next.js',
    'config.mode',
    '@scope/pkg',
    'read/write',
  ];
  type Expected = [status: string, note: string | null];
  const IMPL: Expected = ['implemented', null];
  const NOT_FOUND: Expected = ['unknown', 'not-found'];
  const NO_ANCHOR: Expected = ['unknown', 'no-anchor'];
  const CODE_GONE: Expected = ['unknown', 'code-gone'];
  const PROPOSED: Expected = ['proposed', null];
  type AnchorCase = [name: string, anchors: string[], expected: Expected, how?: Case];
  const cases: AnchorCase[] = [
    // A path in the code, and a path that is gone.
    ['an indexed path', ['src/queue.ts'], IMPL, { prune: true }],
    [
      'a path the commit touched and a name in no file: code-gone',
      ['src/gone.ts', 'noSuchFunction'],
      CODE_GONE,
      { prune: true, touched: ['src/queue.ts', 'src/gone.ts'] },
    ],
    [
      'a path the index held when the record was mined, now removed: code-gone',
      ['src/old.ts'],
      CODE_GONE,
      {
        prune: true,
        before: (store) => add(store, 'src/old.ts', [], 'export const old = 1;'),
        after: (store) => {
          expect(store.decisions.decisionFiles('d1')).toContain('src/old.ts');
          remove(store, 'src/old.ts');
        },
      },
    ],
    [
      'a file the index saw deleted: code-gone',
      ['src/seen.ts'],
      CODE_GONE,
      { prune: true, before: (store) => seenThenDeleted(store, 'src/seen.ts', false) },
    ],
    // An anchor the index never held is not gone: it proves nothing.
    ['an environment name, never held, in a conversation: proposed', ['QUEUE_URL'], PROPOSED, { talk: true }],
    ['a package name, never held, in a conversation: proposed', ['left-pad'], PROPOSED, { talk: true }],
    ['a name that is in no file, in a conversation: proposed', ['noSuchFunction'], PROPOSED, { talk: true }],
    ['a name that is in the code beside one that is gone', ['QUEUE_URL', 'claimJob'], NOT_FOUND],
    // An anchor the product would never index does not count.
    [
      'a build-output archive the commit touched',
      ['dist/app.zip'],
      NO_ANCHOR,
      { talk: true, touched: ['src/queue.ts', 'dist/app.zip'] },
    ],
    [
      'two documents',
      ['memory/queue_notes.md', 'docs/design.md'],
      NO_ANCHOR,
      { talk: true, touched: ['src/queue.ts', 'dist/app.zip'] },
    ],
    [
      'an archive beside a name in no file: the name is looked up',
      ['dist/app.zip', 'noSuchFunction'],
      PROPOSED,
      { talk: true, touched: ['src/queue.ts', 'dist/app.zip'] },
    ],
    [
      'an archive beside a name in the code: the name is looked up',
      ['dist/app.zip', 'claimJob'],
      IMPL,
      { touched: ['src/queue.ts', 'dist/app.zip'] },
    ],
    // Every name has to be in the code; a path does not.
    [
      'a name in the code and a name that is gone',
      ['claimJob', 'removedHelper'],
      NOT_FOUND,
      { touched: ['src/queue.ts', 'src/gone.ts'] },
    ],
    [
      'a name that is gone first, then a path in the code',
      ['removedHelper', 'src/queue.ts'],
      NOT_FOUND,
      { touched: ['src/queue.ts', 'src/gone.ts'] },
    ],
    ['two paths, one gone', ['src/queue.ts', 'src/gone.ts'], IMPL, { touched: ['src/queue.ts', 'src/gone.ts'] }],
    [
      'a name in the code and a path that is gone',
      ['claimJob', 'src/gone.ts'],
      IMPL,
      { touched: ['src/queue.ts', 'src/gone.ts'] },
    ],
    ['a name in the code and a path the index never held', ['claimJob', 'src/new-module.ts'], IMPL],
    [
      'a path the index never held, beside a name in the code and a name that is gone',
      ['claimJob', 'src/new-module.ts', 'removedHelper'],
      NOT_FOUND,
    ],
    // Which anchors are file-like and so never required.
    ['a file name with a version in its last part', ['claimJob', 'src/next.js'], IMPL],
    ['a path written with backslashes', ['claimJob', 'src\\new-module.ts'], IMPL],
    ['a scoped package, a name', ['claimJob', '@scope/pkg'], NOT_FOUND],
    ['a pair with a slash, a name', ['claimJob', 'read/write'], NOT_FOUND],
    ['a folder path with no file name, a name', ['claimJob', 'src/planned/helper'], NOT_FOUND],
    ['an identifier that is in no file, a name', ['claimJob', 'curveSteps'], NOT_FOUND],
    ['a file name with no folder, a name', ['claimJob', 'next.js'], NOT_FOUND],
    ['an indexed file with no extension', ['claimJob', 'src/Makefile', 'src/queue.ts'], IMPL, { before: withMakefile }],
    [
      'a deleted file with no extension',
      ['claimJob', 'src/seen'],
      IMPL,
      { before: (store) => seenThenDeleted(store, 'src/seen', true) },
    ],
    // Documents, spreadsheets, archives and images.
    [
      'a spreadsheet beside a name in the code and a name that is gone',
      ['claimJob', 'releaseLease', `${SPACED}.xlsx`],
      NOT_FOUND,
    ],
    [
      'an image, an archive and a document beside a name in the code',
      ['claimJob', 'figure.png', 'backup.zip', 'docs/notes.md'],
      IMPL,
    ],
    [
      'a document and a spreadsheet only, in a conversation',
      ['docs/notes.md', `${SPACED}.xlsx`],
      NO_ANCHOR,
      { talk: true },
    ],
    [
      'two names in the code and a spreadsheet that is gone',
      ['claimJob', 'nowStamp', `${SPACED}.xlsx`],
      IMPL,
      { before: withClockFile },
    ],
    ['a name in no file', ['noSuchFunction'], NOT_FOUND, { before: withClockFile }],
    ['a path with a separator and a 1 to 5 letter extension, never required', ['claimJob', 'src/a/b.ts'], IMPL],
    ['an archive path with underscores, never required', ['claimJob', 'out/build_1_0.zip'], IMPL],
    ['a planned source file in a folder, never required', ['claimJob', 'src/planned/new_mod.rs'], IMPL],
    ['a path with a space in it is a name, so it is required', ['claimJob', 'src/my folder/a.ts'], NOT_FOUND],
    ['a path in the code and two paths the index never held', ['src/queue.ts', 'src/planned.ts', 'src/next.js'], IMPL],
    ...INDEXED_KINDS.map((f): AnchorCase => [
      `${f}, a kind the indexer reads, in a conversation`,
      [f],
      PROPOSED,
      { talk: true },
    ]),
    ...DOCUMENT_EXTENSIONS.map((x): AnchorCase => [
      `a ${x} document in a conversation`,
      [`${SPACED}.${x}`],
      NO_ANCHOR,
      { talk: true },
    ]),
    ['a document path in a folder, in a conversation', ['docs/notes.md'], NO_ANCHOR, { talk: true }],
    ['a document path with a capital extension and spaces', ['a b/c d.PDF'], NO_ANCHOR, { talk: true }],
    ['a readme', ['README.md'], NO_ANCHOR, { talk: true }],
    ['a file in a build folder', ['dist/app.js'], NO_ANCHOR, { talk: true }],
    // A dotted name is a name, found by the symbols of the index.
    ...['user.id', 'cfg.url', 'this.state', 'opts.mode'].map((a): AnchorCase => [
      `${a}, whose last part is a symbol of an indexed file`,
      [a],
      IMPL,
      { before: withUserFile },
    ]),
    ...DOTTED.map((a): AnchorCase => [
      `${a} that is in no file, beside a name in the code`,
      ['claimJob', a],
      NOT_FOUND,
    ]),
    [
      'a dotted name in no file, alone, in a conversation, with no commit',
      ['user.id'],
      PROPOSED,
      { talk: true, touched: null },
    ],
    // The symbols and phrases of the code.
    ['a symbol', ['claimJob'], IMPL, { prune: true, touched: [] }],
    ['a symbol in another case', ['CLAIMJOB'], IMPL, { prune: true, touched: [] }],
    [
      'a name that is not a symbol, in a conversation',
      ['releaseLease'],
      PROPOSED,
      { prune: true, talk: true, touched: [], talkIndexed: true },
    ],
    ['a phrase the code contains', ['visibility timeout'], IMPL, { prune: true, touched: [] }],
    [
      'a phrase with quotes and search operators',
      ['say "hello" OR NEAR(x) * ^'],
      PROPOSED,
      { prune: true, talk: true, touched: [], talkIndexed: true },
    ],
  ];
  it.each(cases)('%s', async (_name, anchors, [status, note], how = {}) => {
    const store = project();
    how.before?.(store);
    if (how.touched !== null) commit(store, SHA, T, how.touched ?? ['src/queue.ts']);
    if (how.talkIndexed) addTalk(store);
    put(store, (how.talk ? talked : decision)({ anchors }));
    how.after?.(store);
    await expect(recomputeStatuses(store, { prune: how.prune ?? false })).resolves.toBeUndefined();
    expect(store.decisions.get('d1')).toMatchObject({ status, statusNote: note, supersededBy: null });
  });
  it('a record with no commit and anchors that are all missing is proposed', async () => {
    const store = project();
    put(
      store,
      decision({
        episode: 'disc:s1:0',
        anchors: ['src/planned.ts'],
        evidence: [{ ref: 'exchange:s1#u0', quote: 'we should add a planner' }],
      }),
    );
    await recomputeStatuses(store, { prune: false });
    expect(status(store, 'd1')).toBe('proposed');
  });
  it('a record with no commit, an anchor present and a later commit on its files is implemented', async () => {
    const store = project();
    put(store, decision({ episode: 'disc:s1:0', decidedAt: T }), ['src/queue.ts']);
    commit(store, 'c'.repeat(40), T + DAY, ['src/queue.ts']);
    await recomputeStatuses(store, { prune: false });
    expect(status(store, 'd1')).toBe('implemented');
  });
  it('a record with no commit and an anchor present is implemented, whatever commits touched its files', async () => {
    const store = project();
    put(store, decision({ episode: 'disc:s1:0', decidedAt: T }), ['src/queue.ts']);
    commit(store, 'c'.repeat(40), T - DAY, ['src/queue.ts']);
    await recomputeStatuses(store, { prune: false });
    expect(status(store, 'd1')).toBe('implemented');
  });
  it('a record with no anchors is unknown, no-anchor, even from a commit', async () => {
    const store = project();
    commit(store, SHA, T, ['src/queue.ts']);
    put(store, decision({ anchors: [] }), ['src/queue.ts']);
    await recomputeStatuses(store, { prune: true });
    expect(status(store, 'd1')).toBe('unknown');
    expect(store.decisions.get('d1')?.statusNote).toBe('no-anchor');
  });
  it('holds at most 20 files per record: its indexed anchors first, then the episode files', () => {
    const store = project();
    const files = Array.from({ length: 30 }, (_, i) => `f${String(i).padStart(2, '0')}.ts`);
    store.decisions.putDecisions({ id: `commit:${SHA}`, hash: 'h', files }, [decision()]);
    const kept = store.decisions.decisionFiles('d1');
    expect(kept).toHaveLength(20);
    expect(kept).toContain('src/queue.ts');
    expect(store.decisions.decisionsForFile('src/queue.ts', 5).map((d) => d.id)).toEqual(['d1']);
    expect(store.decisions.decisionsForFile('f29.ts', 5)).toEqual([]);
  });
  it('stores the indexed path for an anchor written in another case, so decisionsForFile finds it', () => {
    const store = project();
    store.decisions.putDecisions({ id: `commit:${SHA}`, hash: 'h', files: [] }, [
      decision({ anchors: ['SRC\\Queue.TS'] }),
    ]);
    expect(store.decisions.decisionFiles('d1')).toEqual(['src/queue.ts']);
    expect(store.decisions.decisionsForFile('src/queue.ts', 5).map((d) => d.id)).toEqual(['d1']);
  });
});

// The words that say one choice replaced another, as validation stores them.
const SAYS_SO = {
  replacesQuote: 'This replaces the Redis queue',
  replacesRef: 'commit:a1b2c3d',
  replacesAt: T,
} as const;

describe('replaces', () => {
  it('resolves by exact title among records sharing a file and marks the older record superseded', async () => {
    const store = project();
    commit(store, SHA, T, ['src/queue.ts']);
    put(store, decision({ id: 'old', episode: 'commit:old', title: 'Use Redis for the queue', decidedAt: T - DAY }), [
      'src/queue.ts',
    ]);
    put(
      store,
      decision({
        id: 'new',
        episode: 'commit:new',
        title: 'Use SQLite for the queue',
        decidedAt: T,
        replaces: 'Use Redis for the queue',
        ...SAYS_SO,
      }),
      ['src/queue.ts'],
    );
    await recomputeStatuses(store, { prune: false });
    expect(store.decisions.get('old')).toMatchObject({ status: 'superseded', supersededBy: 'new' });
    expect(store.decisions.get('new')).toMatchObject({ replaces: 'old', supersededBy: null });
    expect(status(store, 'new')).toBe('implemented');
    await recomputeStatuses(store, { prune: false }); // a second run keeps the resolved id
    expect(store.decisions.get('new')?.replaces).toBe('old');
    expect(store.decisions.get('old')?.supersededBy).toBe('new');
  });
  it('keeps a replaces that names no record, or a record sharing no file, as a note', async () => {
    const store = project();
    put(store, decision({ id: 'old', episode: 'commit:old', title: 'Use Redis for the queue', anchors: [] }), [
      'other.ts',
    ]);
    put(store, decision({ id: 'a', episode: 'commit:a', title: 'A', replaces: 'No such record', anchors: [] }), [
      'src/queue.ts',
    ]);
    put(
      store,
      decision({ id: 'b', episode: 'commit:b', title: 'B', replaces: 'Use Redis for the queue', anchors: [] }),
      ['src/queue.ts'],
    );
    await recomputeStatuses(store, { prune: false });
    expect(store.decisions.get('a')?.replaces).toBe('No such record');
    expect(store.decisions.get('b')?.replaces).toBe('Use Redis for the queue');
    expect(store.decisions.get('old')).toMatchObject({ status: 'unknown', supersededBy: null });
  });
  it('keeps a resolved link as a note when the older record is gone', async () => {
    const store = project();
    put(store, decision({ id: 'old', episode: 'commit:old', title: 'Old', anchors: [], decidedAt: T - DAY }), [
      'src/queue.ts',
    ]);
    put(store, decision({ id: 'new', episode: 'commit:new', title: 'New', replaces: 'Old', anchors: [], ...SAYS_SO }), [
      'src/queue.ts',
    ]);
    await recomputeStatuses(store, { prune: false });
    expect(store.decisions.get('new')?.replaces).toBe('old');
    store.decisions.deleteDecision('old');
    await recomputeStatuses(store, { prune: false });
    expect(store.decisions.get('new')?.replaces).toBe('old');
    expect(store.decisions.get('new')?.supersededBy).toBeNull();
  });
});

describe('recomputeStatuses', () => {
  it('is safe on an index with no decisions', async () => {
    const store = new Store(':memory:');
    await expect(recomputeStatuses(store, { prune: true })).resolves.toBeUndefined();
    expect(store.docs.docsOf('decisions')).toEqual([]);
  });
  it('flips implemented to unknown with code-gone when the anchor file is deleted, and the document text follows', async () => {
    const store = project();
    commit(store, SHA, T, ['src/queue.ts'], 'Switch the queue');
    put(store, decision({ anchors: ['src/queue.ts'] }));
    await recomputeStatuses(store, { prune: true });
    const [before] = store.docs.docsOf('decisions');
    expect(before).toMatchObject({ kind: 'decision', source: 'decisions', locator: 'd1' });
    expect(before.text).toContain('Decision (implemented, 2026-01-10): Use SQLite for the queue');
    remove(store, 'src/queue.ts');
    await recomputeStatuses(store, { prune: true });
    expect(status(store, 'd1')).toBe('unknown');
    expect(store.decisions.get('d1')?.statusNote).toBe('code-gone');
    const docs = store.docs.docsOf('decisions');
    expect(docs).toHaveLength(1);
    expect(docs[0].text).toContain('Decision (unknown, 2026-01-10)');
    expect(docs[0].text).toContain(CODE_GONE_NOTE);
    expect(docs[0].text).not.toContain('superseded');
  });
  it('deletes a record whose commit left the index, but only when allowed to prune', async () => {
    const store = project();
    commit(store, SHA, T, ['src/queue.ts']);
    put(store, decision());
    put(
      store,
      decision({
        id: 'd2',
        episode: 'disc:s:0',
        title: 'Both refs gone',
        evidence: [
          { ref: 'commit:a1b2c3d', quote: 'We chose SQLite instead of Redis' },
          { ref: 'commit:eeeeeee', quote: 'something else entirely' },
        ],
      }),
    );
    store.docs.replaceSource('git', [], []);
    await recomputeStatuses(store, { prune: false });
    expect(
      store.decisions
        .all()
        .map((d) => d.id)
        .sort(),
    ).toEqual(['d1', 'd2']);
    await recomputeStatuses(store, { prune: true });
    expect(store.decisions.all()).toEqual([]);
    expect(store.docs.docsOf('decisions')).toEqual([]);
  });
  it('keeps a record while any of its evidence refs still exists', async () => {
    const store = project();
    commit(store, SHA, T, ['src/queue.ts']);
    store.history.replaceExchanges('/h/s.jsonl', 's', [
      {
        seq: 0,
        ts: T,
        userLocator: 's#u0',
        replyLocator: 's#r0',
        userText: 'x',
        replyText: 'y',
        progressText: '',
        flags: [],
      },
    ]);
    put(
      store,
      decision({
        evidence: [
          { ref: 'commit:ffffff0', quote: 'a quote that is long' },
          { ref: 'exchange:s#u0', quote: 'a quote that is long' },
        ],
      }),
    );
    await recomputeStatuses(store, { prune: true });
    expect(store.decisions.get('d1')).toBeDefined();
  });
  it('checks memory refs against the memory notes', async () => {
    const store = project();
    store.docs.replaceSource('/m/n.md', [
      { kind: 'memory', source: '/m/n.md', locator: 'n.md', ts: T, text: 'Memory note n.md:\nx' },
    ]);
    put(
      store,
      decision({ id: 'm1', episode: 'memory:n.md', evidence: [{ ref: 'memory:n.md', quote: 'twelve chars!!' }] }),
    );
    await recomputeStatuses(store, { prune: true });
    expect(store.decisions.get('m1')).toBeDefined();
    store.docs.deleteSource('/m/n.md');
    await recomputeStatuses(store, { prune: true });
    expect(store.decisions.get('m1')).toBeUndefined();
  });
  it('redacts the rendered documents before they are stored', async () => {
    const store = project();
    commit(store, SHA, T, ['src/queue.ts']);
    const secret = ['sk-ant-api03-', 'a'.repeat(40), '-', 'b'.repeat(40)].join('');
    put(store, decision({ reason: `The token is ${secret} in the config.` }));
    await recomputeStatuses(store, { prune: true });
    const [d] = store.docs.docsOf('decisions');
    expect(d.text).not.toContain(secret);
    expect(d.text).toContain('[REDACTED');
  });
});

describe('renderDecision', () => {
  const label = (ref: string): string | null =>
    ({
      'commit:a1b2c3d': 'commit a1b2c3d "Switch the queue"',
      'exchange:s#u1': 'conversation on 2026-01-09',
      'decision:new': 'Use Postgres',
    })[ref] ?? null;
  it('writes the full record', () => {
    const d = decision({
      status: 'superseded',
      supersededBy: 'new',
      alternatives: ['Redis', 'Kafka'],
      evidence: [
        { ref: 'commit:a1b2c3d', quote: 'q' },
        { ref: 'exchange:s#u1', quote: 'q' },
        { ref: 'exchange:gone', quote: 'q' },
      ],
    });
    expect(renderDecision(d, label)).toBe(
      [
        'Decision (superseded, 2026-01-10): Use SQLite for the queue',
        'The queue is stored in SQLite.',
        'Reason: It ships with Node.',
        'Rejected: Redis; Kafka',
        'Replaced by: Use Postgres',
        'Sources: commit a1b2c3d "Switch the queue"; conversation on 2026-01-09',
      ].join('\n'),
    );
  });
  it('says so when there is no reason, and leaves out empty lines', () => {
    const d = decision({ reason: '', alternatives: [], evidence: [{ ref: 'gone', quote: 'q' }] });
    expect(renderDecision(d, label)).toBe(
      `Decision (unknown, 2026-01-10): Use SQLite for the queue\nThe queue is stored in SQLite.\n${NO_REASON}`,
    );
  });
});

describe('retrieval of decision documents', () => {
  it('returns a decision for a "why" question and not for a "how" question', async () => {
    const store = project();
    commit(store, SHA, T, ['src/queue.ts']);
    put(
      store,
      decision({
        title: 'Use SQLite for the queue',
        statement: 'The queue claims jobs through a visibility timeout in SQLite.',
      }),
    );
    await recomputeStatuses(store, { prune: true });
    const why = retrieve(store, 'why does the queue use SQLite visibility timeout', 10, { named: false });
    expect(why.some((h) => h.kind === 'decision')).toBe(true);
    const how = retrieve(store, 'how does the queue use SQLite visibility timeout', 10, { named: false });
    expect(how.length).toBeGreaterThan(0);
    expect(how.some((h) => h.kind === 'decision')).toBe(false);
  });
});

describe('the status line says why a record is not implemented', () => {
  const base = decision({ status: 'unknown' });
  const label = (): string | null => null;
  it('adds nothing for no-anchor', () => {
    expect(renderDecision({ ...base, statusNote: 'no-anchor' }, label)).toBe(
      renderDecision({ ...base, statusNote: null }, label),
    );
  });
  it('says the branch for off-branch, as before', () => {
    const text = renderDecision({ ...base, statusNote: 'off-branch' }, label, 'feature/x');
    expect(text).toContain('Decision (unknown, 2026-01-10)');
    expect(text).toContain(`On branch feature/x, ${OFF_BRANCH_NOTE}.`);
  });
  it('says one fixed sentence for code-gone', () => {
    const text = renderDecision({ ...base, statusNote: 'code-gone' }, label);
    expect(text).toContain(CODE_GONE_NOTE);
    expect(text.split(CODE_GONE_NOTE)).toHaveLength(2);
  });
  it('is set by a recompute: no-anchor, off-branch and code-gone reach the stored record and its document', async () => {
    const store = project();
    commit(store, SHA, T, ['src/queue.ts', 'src/gone.ts']);
    put(store, decision({ id: 'none', episode: 'disc:s:0', title: 'no anchor', anchors: [] }));
    put(store, decision({ id: 'gone', episode: `commit:${SHA}`, title: 'gone', anchors: ['src/gone.ts'] }));
    await recomputeStatuses(store, { prune: false });
    expect(store.decisions.get('none')).toMatchObject({ status: 'unknown', statusNote: 'no-anchor' });
    expect(store.decisions.get('gone')).toMatchObject({ status: 'unknown', statusNote: 'code-gone' });
    const docs = new Map(store.docs.docsOf('decisions').map((d) => [d.locator, d.text]));
    expect(docs.get('gone')).toContain(CODE_GONE_NOTE);
    expect(docs.get('none')).not.toContain(CODE_GONE_NOTE);
    // An implemented record carries no note.
    put(store, decision({ id: 'ok', episode: 'commit:ok', title: 'ok', anchors: ['src/queue.ts'] }));
    await recomputeStatuses(store, { prune: false });
    expect(store.decisions.get('ok')).toMatchObject({ status: 'implemented', statusNote: null });
  });
});
