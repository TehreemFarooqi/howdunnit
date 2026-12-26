import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Store } from '../../../../src/main/brain/index/store';
import { Lookup } from '../../../../src/main/brain/lookup/lookup';
import type { DocKind, NewDoc } from '../../../../src/main/brain/types';
import type { Decision } from '../../../../src/main/brain/model/decision';
import { COUNT_TEXTS } from '../../../../src/main/brain/index/store/lookup-rows';
import { retrieve } from '../../../../src/main/brain/retrieve/retrieve';
import { at, project, type FilePart } from './project';
import { REGEX_BACKTRACK_CEILING_MS } from '../../../helpers/regex-ceiling';

const open: Store[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.close();
});
const made = (files: Record<string, Array<string | FilePart>>): Store => {
  const s = project(files);
  open.push(s);
  return s;
};

const doc = (kind: DocKind, locator: string, text: string): NewDoc => ({ kind, source: 'h', locator, ts: 1, text });
const history = (store: Store, docs: NewDoc[]) => store.docs.replaceSource('h', docs);
const filler = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`other${i}.ts`, [`const shelf${i} = ${i};`]]));

const counts = async (store: Store, question: string): Promise<string> =>
  (await Lookup.load(store)).counts(store, question);

describe('where the words of a question stand', () => {
  it('tells of at most eight words, the rarest first', async () => {
    const words = [
      'anchor',
      'ballast',
      'capstan',
      'davit',
      'ensign',
      'fathom',
      'gunwale',
      'halyard',
      'keel',
      'lanyard',
    ];
    const store = made({ ...filler, ...Object.fromEntries(words.map((w) => [`${w}.ts`, [`const x = '${w}';`]])) });
    const out = await counts(store, words.join(' '));
    expect(out.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(8);
  });

  it('asks the history only about the words it tells of', async () => {
    const words = Array.from({ length: 20 }, (_, i) => `gadget${String.fromCharCode(97 + i)}x`);
    const store = made({ ...filler, ...Object.fromEntries(words.map((w) => [`${w}.ts`, [`const x = '${w}';`]])) });
    const lookup = await Lookup.load(store);
    const asked = vi.spyOn(store.lookup, 'matchingThings');
    lookup.counts(store, words.join(' '));
    expect(asked.mock.calls.length).toBeLessThanOrEqual(8);
  });

  it('gives the lines when there are few, with those of tests apart', async () => {
    const store = made({
      ...filler,
      'src/post.ts': ['send by zeppelin\nand wait'],
      'conf.yml': [{ text: 'zeppelins: 3', kind: 'config' }],
      'tests/post.test.ts': [{ text: 'a zeppelin\nanother zeppelin', kind: 'test' }],
    });
    const out = await counts(store, 'What about the zeppelin?');
    expect(out).toContain('src/post.ts:1: send by zeppelin');
    expect(out).toContain('conf.yml:1: zeppelins: 3');
    expect(out).toContain('in tests: 2 lines in 1 files, such as tests/post.test.ts');
  });

  it('counts by file when there are many, and says nothing of a word that is everywhere', async () => {
    const many = Array.from({ length: 6 }, () => 'harbour').join('\n');
    const store = made({ ...filler, 'a.ts': [many], 'b.ts': [many] });
    const out = await counts(store, 'harbour const');
    expect(out).toContain('12 lines in 2 code and settings files: a.ts (6), b.ts (6)');
    expect(out).not.toContain('"const"');
  });

  it('does not report a word as absent that only the history holds', async () => {
    const store = made(filler);
    history(store, [
      doc('commit', 'aaa', 'Commit aaa1234 (2026-01-01): retire the scorecard'),
      doc('message', 'm1', 'Keep the scorecard until June'),
      doc('memory', 'n1', 'The scorecard is weekly'),
    ]);
    const line = (await counts(store, 'where is the scorecard')).split('\n').find((l) => l.includes('scorecard'))!;
    expect(line).toContain('in none of the code and settings read');
    expect(line).toContain('1 commits, 1 conversation entries, 1 memory notes, 0 decisions');
  });

  const many = (n: number): NewDoc[] =>
    Array.from({ length: n }, (_, i) => doc('message', `m${i}`, `entry ${i} about the scorecard`));
  const historyOf = async (store: Store) =>
    (await counts(store, 'where is the scorecard')).split('\n').find((l) => l.includes('scorecard'))!;

  it('counts the history of a word up to the bound', async () => {
    const store = made(filler);
    history(store, many(COUNT_TEXTS));
    expect(await historyOf(store)).toContain(`${COUNT_TEXTS} conversation entries`);
  });

  it('stops counting a word that stands in more texts than that, and says more than how many', async () => {
    const store = made(filler);
    history(store, [...many(COUNT_TEXTS + 1), doc('commit', 'aaa', 'Commit aaa1234 (2026-01-01): the scorecard')]);
    const line = await historyOf(store);
    expect(line).toContain(`more than ${COUNT_TEXTS} texts`);
    expect(line).not.toContain('conversation entries');
  });

  it('counts such a word for the search no further, and still finds a record added after the others', () => {
    const store = made(filler);
    history(store, [...many(COUNT_TEXTS + 20), doc('decision', 'd1', 'We keep the scorecard until June')]);
    expect(store.lookup.matchingByKind('"scorecard"')).toBeNull();
    expect(retrieve(store, 'why the scorecard', 8, { named: false }).map((h) => h.locator)).toContain('d1');
  });

  const bullet = (out: string, word: string) => out.split('\n').find((l) => l.startsWith(`- "${word}"`));

  it('leaves out a word whose pieces were not all read, and says no other word is absent for it', async () => {
    const long = `harbour ${'and so on '.repeat(400)}`;
    const store = made({
      ...filler,
      'big.ts': Array.from({ length: 200 }, () => long),
      'bay.ts': Array.from({ length: 200 }, () => `bay ${'and so on '.repeat(400)}`),
      'src/post.ts': ['send by zeppelin'],
    });
    const out = await counts(store, 'harbour bay zeppelin');
    expect(bullet(out, 'harbour')).toBeUndefined();
    expect(bullet(out, 'bay')).toBeUndefined();
    expect(bullet(out, 'zeppelin')).toContain('only on these lines');
    expect(out).toContain('src/post.ts:1: send by zeppelin');
  }, 30_000);

  it('says of a word that stands only in tests that the code does not hold it', async () => {
    const store = made({ ...filler, 'tests/post.test.ts': [{ text: 'a zeppelin', kind: 'test' }] });
    const line = bullet(await counts(store, 'zeppelin'), 'zeppelin');
    expect(line).toContain('in none of the code and settings read');
    expect(line).toContain('in tests: 1 lines in 1 files, such as tests/post.test.ts');
  });

  it('gives a word that stands only in conversations with where it stands', async () => {
    const store = made(filler);
    history(store, [doc('message', 'm1', 'we should try a zeppelin')]);
    const line = bullet(await counts(store, 'zeppelin'), 'zeppelin');
    expect(line).toContain('in none of the code and settings read');
    expect(line).toContain('0 commits, 1 conversation entries, 0 memory notes, 0 decisions');
  });

  it('counts a whole word and not a part of one', async () => {
    // The file's own name is the word, so its pieces are read for it.
    const store = made({ ...filler, 'cat.ts': ['the catalogue of cattle'] });
    expect(bullet(await counts(store, 'where is the cat'), 'cat')).toContain('in none of the code and settings read');
  });

  it('counts no line of a file the index no longer holds', async () => {
    const store = made({ ...filler, 'gone.ts': ['send by zeppelin'], 'kept.ts': ['a zeppelin'] });
    const lookup = await Lookup.load(store);
    const out = lookup.counts(store, 'zeppelin', (rel) => rel !== 'gone.ts');
    expect(out).toContain('kept.ts:1');
    expect(out).not.toContain('gone.ts');
  });

  it('puts the rare words first and stays within 1,500 characters', async () => {
    const words = Array.from({ length: 40 }, (_, i) => `gadget${String.fromCharCode(97 + (i % 26))}${i}x`);
    const store = made({ ...filler, 'a.ts': [`${words.join(' ')}\n`.repeat(5)] });
    const out = await counts(store, `${words.join(' ')} shelf3`);
    expect(out.length).toBeLessThanOrEqual(1_500);
    const first = await counts(store, 'gadgeta0x nowhereword');
    expect(first.indexOf('nowhereword')).toBeLessThan(first.indexOf('gadgeta0x'));
  });

  it('stays quick with a very long question, very long lines and a word in every piece', async () => {
    const line = 'zeppelin '.repeat(900);
    const store = made(Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`f${i}.ts`, [line, line, line]])));
    const lookup = await Lookup.load(store);
    const before = performance.now();
    lookup.counts(store, `zeppelin ${'x-ray_'.repeat(50_000)}`);
    expect(performance.now() - before).toBeLessThan(1_000);
  }, 30_000);
});

describe('what is behind the lines that are shown', () => {
  const shown = [{ rel: 'a.ts', ...at(0) }];
  const commit = (sha: string, subject: string, body = '') =>
    doc('commit', sha, `Commit ${sha.slice(0, 7)} (2026-01-0${sha[0]}): ${subject}\n${body}`);
  const setup = (commits: Array<[string, string, string?]>, files: Record<string, number> = {}) => {
    const store = made({ 'a.ts': ['one', 'two'] });
    store.docs.replaceSource(
      'git',
      commits.map(([sha, subject, body]) => ({ ...commit(sha, subject, body), source: 'git' })),
      commits.flatMap(([sha]) =>
        Array.from({ length: files[sha] ?? 1 }, (_, i) => ({ sha, path: i === 0 ? 'a.ts' : `f${i}.bin` })),
      ),
    );
    store.lineCommits.replaceOfFile(
      'a.ts',
      store.files.fileHash('a.ts') ?? '',
      commits.map(([sha], i) => ({ l0: i + 1, l1: i + 1, sha })),
    );
    return store;
  };
  const behind = async (store: Store, question: string) =>
    (await Lookup.load(store))
      .behind(store, question, shown)
      .map((t) => t.text)
      .join('\n');

  it('tells the commits that last changed them, without the lines that name people', async () => {
    const trailers = ['Signed-off-by', 'Co-authored-by', 'Reviewed-by', 'Acked-by', 'Tested-by', 'Reported-by', 'Cc'];
    const body = ['The van was slow.', ...trailers.map((t, i) => `${t}: Ada <ada${i}@b.test>`)].join('\n');
    const store = setup([['1aaaaaaaa', 'send by zeppelin', body]]);
    const out = await behind(store, 'why zeppelin');
    expect(out).toContain('commit 1aaaaaa "send by zeppelin" last changed a.ts:1-1');
    expect(out).toContain('The van was slow.');
    expect(out).not.toMatch(/Ada|@b\.test/);
  });

  it('leaves out any other line by someone or for someone when an address follows, and keeps the commit’s own text', async () => {
    const body = [
      'The van was slow.',
      'Suggested-by: Ada <ada@b.test>',
      '  Co-developed-by: Bob <bob@b.test>',
      'cc: <carol@b.test>',
      'cc: -O2 is now the default',
      'Sorted-by: weight, then size',
    ].join('\n');
    const store = setup([['1aaaaaaaa', 'send by zeppelin', body]]);
    const out = await behind(store, 'why zeppelin');
    expect(out).not.toMatch(/Ada|Bob|carol|@b\.test/);
    expect(out).toContain('cc: -O2 is now the default');
    expect(out).toContain('Sorted-by: weight, then size');
  });

  it('takes no longer over a long line that nearly names someone', async () => {
    // One line to a commit: only the first 4,000 characters of a commit's text are looked at.
    const bodies = [`${'a-'.repeat(1990)}: <`, ...Array<string>(6).fill(`cc: ${'<a@'.repeat(1320)}`)];
    const store = setup(bodies.map((body, i) => [`${i + 1}aaaaaaaa`, 'send by zeppelin', body]));
    const lookup = await Lookup.load(store);
    const all = [{ rel: 'a.ts', l0: 1, l1: bodies.length }];
    const started = performance.now();
    lookup.behind(store, 'why zeppelin', all);
    expect(performance.now() - started).toBeLessThan(REGEX_BACKTRACK_CEILING_MS);
  });

  it('gives four at most, none of routine upkeep, of many files or about lines that are not shown', async () => {
    const store = setup(
      [
        ['1aaaaaaaa', 'chore: bump'],
        ['2aaaaaaaa', 'a very wide change'],
        ['3aaaaaaaa', 'three'],
        ['4aaaaaaaa', 'four'],
        ['5aaaaaaaa', 'five'],
        ['6aaaaaaaa', 'six'],
        ['7aaaaaaaa', 'seven'],
        ['8aaaaaaaa', 'eight'],
        ['9aaaaaaaa', 'nine'],
        ['1bbbbbbbb', 'ten'],
        ['2bbbbbbbb', 'not shown'],
      ],
      { '2aaaaaaaa': 31 },
    );
    const out = await behind(store, 'x');
    expect(out.match(/commit /g)).toHaveLength(4);
    expect(out).not.toMatch(/bump|very wide|not shown/);
  });

  const lineOf = (out: string, sha: string) => out.split('\n').some((l) => l.includes(`commit ${sha}`));

  it('leaves out a commit of routine upkeep and one of more than 30 files', async () => {
    const store = setup(
      [
        ['1aaaaaaaa', 'chore: bump'],
        ['2aaaaaaaa', 'a very wide change'],
        ['3aaaaaaaa', 'three'],
      ],
      { '2aaaaaaaa': 31 },
    );
    const out = await behind(store, 'x');
    expect(lineOf(out, '1aaaaaa')).toBe(false);
    expect(lineOf(out, '2aaaaaa')).toBe(false);
    expect(lineOf(out, '3aaaaaa')).toBe(true);
  });

  it('tells the commits from the oldest to the newest, whatever fits best', async () => {
    const store = setup([
      ['3aaaaaaaa', 'send by zeppelin'],
      ['1aaaaaaaa', 'one'],
      ['2aaaaaaaa', 'two'],
    ]);
    const out = await behind(store, 'zeppelin');
    expect([...out.matchAll(/commit (\w{7})/g)].map((m) => m[1])).toEqual(['1aaaaaa', '2aaaaaa', '3aaaaaa']);
  });

  it('counts a commit that is spread over many places of the project for less', async () => {
    const store = made({ 'a.ts': ['one', 'two'], 'z.ts': ['z'] });
    const commits: Array<[string, string]> = [
      ['1aaaaaaaa', 'zeppelin harbour'],
      ['2aaaaaaaa', 'zeppelin'],
      ['3aaaaaaaa', 'zeppelin'],
      ['4aaaaaaaa', 'zeppelin'],
      ['5aaaaaaaa', 'zeppelin'],
    ];
    store.docs.replaceSource(
      'git',
      commits.map(([sha, subject]) => ({ ...commit(sha, subject), source: 'git' })),
      commits.map(([sha]) => ({ sha, path: 'a.ts' })),
    );
    store.lineCommits.replaceOfFile(
      'a.ts',
      store.files.fileHash('a.ts') ?? '',
      commits.map(([sha], i) => ({ l0: i + 1, l1: i + 1, sha })),
    );
    store.lineCommits.replaceOfFile(
      'z.ts',
      store.files.fileHash('z.ts') ?? '',
      Array.from({ length: 1_000 }, (_, i) => ({ l0: i + 1, l1: i + 1, sha: '1aaaaaaaa' })),
    );
    const out = await behind(store, 'zeppelin harbour');
    expect(lineOf(out, '1aaaaaa')).toBe(false);
    expect(out.match(/commit /g)).toHaveLength(4);
  });

  it('marks a decision that was replaced since', async () => {
    const store = setup([['1aaaaaaaa', 'send by zeppelin']]);
    const record = (id: string, title: string, status: Decision['status']): Decision => ({
      id,
      episode: 'e1',
      title,
      statement: 's',
      reason: 'r',
      alternatives: [],
      kind: 'behaviour',
      anchors: [],
      evidence: [],
      status,
      decidedAt: 1,
      supersededBy: null,
      replaces: null,
      model: 'm',
    });
    store.decisions.putDecisions({ id: 'e1', hash: 'h', files: ['a.ts'] }, [
      record('d1', 'Letters go by sea', 'superseded'),
      record('d2', 'Letters go by air', 'implemented'),
    ]);
    const lines = (await behind(store, 'x')).split('\n');
    expect(lines.find((l) => l.includes('by sea'))).toContain('(replaced since)');
    expect(lines.find((l) => l.includes('by air'))).not.toContain('(replaced since)');
  });

  it('gives the decisions recorded about those files, and the commits of the file as it is now', async () => {
    const store = setup([['1aaaaaaaa', 'send by zeppelin']]);
    const decision: Decision = {
      id: 'd1',
      episode: 'e1',
      title: 'Letters go by air',
      statement: 's',
      reason: 'r',
      alternatives: [],
      kind: 'behaviour',
      anchors: [],
      evidence: [],
      status: 'implemented',
      decidedAt: 1,
      supersededBy: null,
      replaces: null,
      model: 'm',
    };
    store.decisions.putDecisions({ id: 'e1', hash: 'h', files: ['a.ts'] }, [decision]);
    expect(await behind(store, 'x')).toContain('the recorded decision "Letters go by air" is about a.ts');

    store.lineCommits.replaceOfFile('a.ts', 'another hash', [{ l0: 1, l1: 1, sha: '1aaaaaaaa' }]);
    expect(await behind(store, 'x')).not.toContain('send by zeppelin');
  });

  it('stays within 2,000 characters with endless messages', async () => {
    const commits = Array.from(
      { length: 4 },
      (_, i) => [`${i + 1}aaaaaaaa`, 'y'.repeat(300), 'z '.repeat(900)] as [string, string, string],
    );
    const out = await behind(setup(commits), 'x');
    expect(out.length).toBeLessThanOrEqual(2_000);
    expect(out).toContain('commit ');
  });
});
