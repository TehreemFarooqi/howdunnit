import { describe, expect, it } from 'vitest';
import { buildEpisodes, exchangeSignal } from '../../../../src/main/brain/understand/episodes';
import type { Exchange } from '../../../../src/main/brain/index/sources/exchanges';
import { Store } from '../../../../src/main/brain/index/store';
import { commitHeadLine } from '../../../../src/main/brain/index/commit-branch';

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const SHA2 = 'b2c3d4e5f60718293a4b5c6d7e8f901234567890';
const T = Date.UTC(2026, 0, 10, 12, 0, 0);
const MIN = 60_000;

function exchange(
  session: string,
  seq: number,
  ts: number,
  user: string,
  reply: string,
  flags: string[] = [],
): Exchange {
  return {
    seq,
    ts,
    userLocator: `${session}#u${seq}`,
    replyLocator: `${session}#r${seq}`,
    userText: user,
    replyText: reply,
    progressText: '',
    flags,
  };
}

function commitDoc(sha: string, ts: number, message: string) {
  return {
    kind: 'commit' as const,
    source: 'git',
    locator: sha,
    ts,
    text: `Commit ${sha.slice(0, 7)} (2026-01-10): ${message}`,
  };
}

function addSession(store: Store, session: string, rows: Exchange[]): void {
  store.history.replaceExchanges(`/h/${session}.jsonl`, session, rows);
  store.files.putFile({
    path: `/h/${session}.jsonl`,
    kind: 'session',
    size: 1,
    mtimeMs: 1,
    present: true,
    info: JSON.stringify({
      sessionId: session,
      included: true,
      firstTs: rows[0]?.ts ?? T,
      lastTs: rows[rows.length - 1]?.ts ?? T,
    }),
  });
}

describe('exchangeSignal', () => {
  it('scores 2 per cue word in a prompt, 1 in a reply, 5 per choice or plan flag', () => {
    expect(exchangeSignal({ userText: 'We chose this because it is simple', replyText: '', flags: [] })).toBe(4);
    expect(exchangeSignal({ userText: '', replyText: 'Instead of that we keep it', flags: [] })).toBe(2);
    expect(exchangeSignal({ userText: 'ok', replyText: 'ok', flags: ['choice', 'plan-approved', 'interrupted'] })).toBe(
      10,
    );
    expect(exchangeSignal({ userText: 'Don’t do it, rather than that', replyText: '', flags: [] })).toBe(4);
    expect(exchangeSignal({ userText: 'the becauseless answers', replyText: '', flags: [] })).toBe(0);
  });

  it('counts the developer directives only in a prompt, at 2 each', () => {
    for (const text of [
      'We should do it',
      "We shouldn't do it",
      'It must work',
      'We need to move',
      "Let's go",
      'We want it fast',
      "I don't want that",
      'Make sure it runs',
    ]) {
      expect(exchangeSignal({ userText: text, replyText: '', flags: [] }), text).toBeGreaterThanOrEqual(2);
      expect(exchangeSignal({ userText: '', replyText: text, flags: [] }), text).toBeLessThanOrEqual(1);
    }
    expect(exchangeSignal({ userText: 'We should do it', replyText: '', flags: [] })).toBe(2);
    expect(exchangeSignal({ userText: "We shouldn't do it", replyText: '', flags: [] })).toBe(2);
    expect(exchangeSignal({ userText: 'shoulder to cry on', replyText: '', flags: [] })).toBe(0);
  });
});

describe('commit episodes', () => {
  const LONG = `Switch the queue to SQLite\n${'We chose SQLite instead of Redis because it ships with Node and needs no server. '.repeat(4)}`;

  it('is one commit with its full message and the names of the files it touched', () => {
    const store = new Store(':memory:');
    store.docs.replaceSource(
      'git',
      [commitDoc(SHA, T, LONG)],
      [
        { sha: SHA, path: 'src/queue.ts' },
        { sha: SHA, path: 'src/db.ts' },
      ],
    );
    const eps = buildEpisodes(store).filter((e) => e.kind === 'commit');
    expect(eps).toHaveLength(1);
    const e = eps[0];
    expect(e.id).toBe(`commit:${SHA}`);
    expect(e.text).toContain('Switch the queue to SQLite');
    expect(e.text).toContain('We chose SQLite instead of Redis');
    expect(e.text).toContain('- src/db.ts');
    expect(e.text).toContain('- src/queue.ts');
    expect(Object.keys(e.refs)).toEqual(['commit:a1b2c3d']);
    expect(e.refs['commit:a1b2c3d']).toContain('We chose SQLite instead of Redis because it ships with Node');
    expect(e.files).toEqual(['src/db.ts', 'src/queue.ts']);
    expect(e.ts).toBe(T);
    expect(e.signal).toBe(2);
    expect(e.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('names at most 40 files, whatever else a commit touched', () => {
    const store = new Store(':memory:');
    store.docs.replaceSource(
      'git',
      [commitDoc(SHA, T, LONG)],
      Array.from({ length: 55 }, (_, i) => ({ sha: SHA, path: `src/f${String(i).padStart(2, '0')}.ts` })),
    );
    const e = buildEpisodes(store)[0];
    expect(e.files).toHaveLength(40);
    expect(e.text.match(/^- src\//gm)).toHaveLength(40);
  });

  it('reads no patch and no conversation with a commit', () => {
    const store = new Store(':memory:');
    store.docs.replaceSource('git', [commitDoc(SHA, T, LONG)], [{ sha: SHA, path: 'src/queue.ts' }]);
    addSession(store, 's1', [exchange('s1', 0, T - MIN, 'Use SQLite because it is simple', 'ok')]);
    const commit = buildEpisodes(store).find((e) => e.kind === 'commit')!;
    expect(Object.keys(commit.refs)).toEqual(['commit:a1b2c3d']);
    expect(commit.text).not.toContain('Use SQLite because');
  });

  it('groups commits whose message body is under 200 characters, oldest first, 20 to an episode', () => {
    const store = new Store(':memory:');
    const shas = Array.from({ length: 45 }, (_, i) => `${String(i + 10)}${'0'.repeat(38)}`);
    store.docs.replaceSource(
      'git',
      shas.map((sha, i) => commitDoc(sha, T + i * MIN, `Tweak ${i}\nA short body.`)),
      shas.map((sha, i) => ({ sha, path: `src/f${i}.ts` })),
    );
    const eps = buildEpisodes(store).filter((e) => e.kind === 'commit');
    expect(eps).toHaveLength(3);
    const byId = new Map(eps.map((e) => [e.id, e]));
    const first = byId.get(`commits:${shas[0]}`)!;
    expect(Object.keys(first.refs)).toEqual(shas.slice(0, 20).map((s) => `commit:${s.slice(0, 7)}`));
    expect(first.refs[`commit:${shas[3].slice(0, 7)}`]).toBe('Tweak 3\n\nA short body.');
    expect(Object.keys(byId.get(`commits:${shas[20]}`)!.refs)).toHaveLength(20);
    expect(Object.keys(byId.get(`commits:${shas[40]}`)!.refs)).toHaveLength(5);
    expect(first.text).toContain('src/f0.ts');
  });

  it('gives each commit ref of a group its own time', () => {
    const store = new Store(':memory:');
    const shas = Array.from({ length: 3 }, (_, i) => `${String(i + 10)}${'0'.repeat(38)}`);
    store.docs.replaceSource(
      'git',
      shas.map((sha, i) => commitDoc(sha, T + i * MIN, `Tweak ${i}\nA short body.`)),
      shas.map((sha, i) => ({ sha, path: `src/f${i}.ts` })),
    );
    const group = buildEpisodes(store).find((e) => e.id === `commits:${shas[0]}`)!;
    expect(group.refTimes).toEqual(Object.fromEntries(shas.map((s, i) => [`commit:${s.slice(0, 7)}`, T + i * MIN])));
  });

  it('leaves a commit with a long body on its own and groups only the short ones', () => {
    const store = new Store(':memory:');
    store.docs.replaceSource(
      'git',
      [commitDoc(SHA, T, LONG), commitDoc(SHA2, T + MIN, 'Fix typo')],
      [{ sha: SHA, path: 'a.ts' }],
    );
    const eps = buildEpisodes(store).filter((e) => e.kind === 'commit');
    expect(eps.map((e) => e.id).sort()).toEqual([`commit:${SHA}`, `commits:${SHA2}`].sort());
    expect(eps.find((e) => e.id === `commits:${SHA2}`)!.refs).toEqual({ 'commit:b2c3d4e': 'Fix typo' });
  });
});

describe('discussion episodes', () => {
  it('turns a run with a choice flag into an episode', () => {
    const store = new Store(':memory:');
    addSession(store, 's2', [
      exchange('s2', 0, T, 'Which database?', 'Postgres or SQLite.', ['choice']),
      exchange('s2', 1, T + MIN, 'SQLite', 'Going with SQLite.'),
    ]);
    const eps = buildEpisodes(store);
    expect(eps).toHaveLength(1);
    expect(eps[0].id).toBe('disc:s2:0');
    expect(eps[0].kind).toBe('discussion');
    expect(eps[0].signal).toBe(5);
    expect(Object.keys(eps[0].refs)).toEqual(['exchange:s2#u0', 'exchange:s2#u1']);
    expect(eps[0].files).toEqual([]);
  });

  it('keeps every exchange stored and searchable when a session mixes runs below and above the threshold', () => {
    const store = new Store(':memory:');
    const rows = Array.from({ length: 24 }, (_, i) => {
      const quiet = i < 8 || i >= 16;
      const word = i === 3 ? 'zanzibar' : `step${i}`;
      return exchange(
        's6',
        i,
        T + i * MIN,
        quiet ? `run the ${word} tests` : `we chose option ${i}`,
        'ok',
        i === 10 ? ['choice'] : [],
      );
    });
    addSession(store, 's6', rows);
    store.docs.replaceSource(
      '/h/s6.jsonl',
      rows.map((e) => ({
        kind: 'message' as const,
        source: '/h/s6.jsonl',
        locator: e.userLocator,
        ts: e.ts,
        text: e.userText,
      })),
    );
    const eps = buildEpisodes(store).filter((e) => e.kind === 'discussion');
    // Only the middle run reaches the threshold; the first and the last runs are not episodes.
    expect(eps.map((e) => e.id)).toEqual(['disc:s6:8']);
    expect(store.history.exchangesOf('s6')).toHaveLength(24);
    expect(store.docs.search('zanzibar', 5, ['message']).map((h) => h.locator)).toEqual(['s6#u3']);
  });

  it('yields none for a low-signal run', () => {
    const store = new Store(':memory:');
    addSession(store, 's3', [
      exchange('s3', 0, T, 'run the tests', 'They pass.'),
      exchange('s3', 1, T + MIN, 'thanks', 'You are welcome.'),
    ]);
    expect(buildEpisodes(store)).toEqual([]);
  });

  it('puts every exchange of a 30-exchange session in exactly one run of at most 8, in order', () => {
    const store = new Store(':memory:');
    addSession(
      store,
      's4',
      Array.from({ length: 30 }, (_, i) => exchange('s4', i, T + i * MIN, `we chose option ${i}`, 'ok')),
    );
    const eps = buildEpisodes(store)
      .filter((e) => e.kind === 'discussion')
      .sort((a, b) => Number(a.id.split(':')[2]) - Number(b.id.split(':')[2]));
    expect(eps.map((e) => e.id)).toEqual(['disc:s4:0', 'disc:s4:8', 'disc:s4:16', 'disc:s4:24']);
    expect(eps.flatMap((e) => Object.keys(e.refs))).toEqual(Array.from({ length: 30 }, (_, i) => `exchange:s4#u${i}`));
    for (const e of eps) expect(Object.keys(e.refs).length).toBeLessThanOrEqual(8);
  });

  it('starts a new run before 12,000 characters would be passed, each prompt and reply cut to 1,500', () => {
    const store = new Store(':memory:');
    const big = 'w '.repeat(4000);
    addSession(
      store,
      's5',
      Array.from({ length: 6 }, (_, i) => exchange('s5', i, T + i * MIN, `we chose ${big}`, big)),
    );
    const eps = buildEpisodes(store).filter((e) => e.kind === 'discussion');
    expect(eps.length).toBeGreaterThan(1);
    expect(eps.flatMap((e) => Object.keys(e.refs))).toHaveLength(6);
    for (const e of eps) {
      expect(e.text.length).toBeLessThanOrEqual(12_000 + 100);
      expect(e.text).not.toContain('w '.repeat(900));
    }
    const first = eps.find((e) => e.id === 'disc:s5:0')!;
    expect(first.refs['exchange:s5#u0'].length).toBeGreaterThan(8000); // the ref keeps the stored text
  });

  it('counts a developer directive in a prompt: "we should not delete anything, keep it all" reaches the threshold', () => {
    const store = new Store(':memory:');
    addSession(store, 's6', [exchange('s6', 0, T, 'we should not delete anything, keep it all', 'Understood.')]);
    const eps = buildEpisodes(store);
    expect(eps.map((e) => e.id)).toEqual(['disc:s6:0']);
    expect(eps[0].signal).toBeGreaterThanOrEqual(3);
  });
});

describe('memory episodes and ordering', () => {
  it('turns a memory note into an episode with signal 4 and a memory ref', () => {
    const store = new Store(':memory:');
    store.docs.replaceSource('/m/note.md', [
      {
        kind: 'memory',
        source: '/m/note.md',
        locator: 'note.md',
        ts: T,
        text: 'Memory note note.md:\nPrefer plain SQL over an ORM.',
      },
      {
        kind: 'memory',
        source: '/m/note.md',
        locator: 'note.md',
        ts: T,
        text: 'Memory note note.md:\nNever store keys in the repo.',
      },
    ]);
    const eps = buildEpisodes(store);
    expect(eps).toHaveLength(1);
    expect(eps[0]).toMatchObject({ id: 'memory:note.md', kind: 'memory', signal: 4, files: [] });
    expect(Object.keys(eps[0].refs)).toEqual(['memory:note.md']);
    expect(eps[0].refs['memory:note.md']).toContain('Prefer plain SQL over an ORM.');
    expect(eps[0].refs['memory:note.md']).toContain('Never store keys in the repo.');
    expect(eps[0].text).toContain('Prefer plain SQL over an ORM.');
  });

  it('orders by signal, then newest first', () => {
    const store = new Store(':memory:');
    store.docs.replaceSource('/m/a.md', [
      { kind: 'memory', source: '/m/a.md', locator: 'a.md', ts: T, text: 'Memory note a.md:\nold' },
    ]);
    store.docs.replaceSource('/m/b.md', [
      { kind: 'memory', source: '/m/b.md', locator: 'b.md', ts: T + 1000, text: 'Memory note b.md:\nnew' },
    ]);
    addSession(store, 's5', [exchange('s5', 0, T, 'a', 'b', ['choice', 'plan-rejected'])]);
    expect(buildEpisodes(store).map((e) => e.id)).toEqual(['disc:s5:0', 'memory:b.md', 'memory:a.md']);
  });

  it('returns a mined episode only when its text changed', () => {
    const store = new Store(':memory:');
    store.docs.replaceSource('/m/a.md', [
      { kind: 'memory', source: '/m/a.md', locator: 'a.md', ts: T, text: 'Memory note a.md:\none' },
    ]);
    const first = buildEpisodes(store)[0];
    store.decisions.putDecisions({ id: first.id, hash: first.hash }, []);
    expect(buildEpisodes(store)).toEqual([]);
    store.docs.replaceSource('/m/a.md', [
      { kind: 'memory', source: '/m/a.md', locator: 'a.md', ts: T, text: 'Memory note a.md:\ntwo' },
    ]);
    const changed = buildEpisodes(store);
    expect(changed.map((e) => e.id)).toEqual(['memory:a.md']);
    expect(changed[0].hash).not.toBe(first.hash);
  });

  it('is empty for an index with nothing in it', () => {
    expect(buildEpisodes(new Store(':memory:'))).toEqual([]);
  });
});

describe('commits of update bots and releases', () => {
  const long = ' The earlier setup needed a separate server process, which made local work slow.'.repeat(3);
  /** The commit refs of every piece, for one commit with a short message (read in a pack) and one with a long one. */
  function read(message: string): { refs: string[]; found: number } {
    const store = new Store(':memory:');
    const [subject, ...body] = message.split('\n');
    store.docs.replaceSource(
      'git',
      [commitDoc(SHA, T, message), commitDoc(SHA2, T + MIN, `${subject}\n${body.join('\n')}${long}`)],
      [],
    );
    // Both stay in the word search, read or not.
    const found = new Set(store.docs.search('Commit', 10, ['commit']).map((h) => h.locator)).size;
    return { refs: buildEpisodes(store).flatMap((e) => Object.keys(e.refs)), found };
  }

  it.each([
    'Bump lodash from 4.17.20 to 4.17.21',
    'Bumps actions/checkout from 4.1.0 to 4.2.0 (#12)',
    'chore: bump vite from 5.0.1 to 5.0.2',
    'build(deps): bump the npm group with 3 updates',
    'chore(deps-dev): update vitest',
    'chore(deps): bump the actions group across 1 directory with 4 updates',
    'chore(deps): update dependency apple/swift-log to from: "1.6.4"',
    'Update dependency typescript to v5',
    'Update module golang.org/x/net to v0.30.0',
    'Update docker tag postgres to v16 (#31)',
    'Update dependency actions/checkout to 8f4b7f84864484a7bf31766abe9204da3cbe65b3',
    'Update github/codeql-action action to v4.31.2\nrenovate[bot] opened this.',
    'Update module golang.org/x/net to v0.40.0',
    'Bump the pinned action\ndependabot[bot] opened this.',
    'chore: update the lock file\nSigned-off-by: dependabot <support@example.invalid>',
    'Release 1.2.3',
    'chore: release v1.2.3',
    'chore(release): 1.2.3 (#40)',
    '[release] 2.0.0',
  ])('are not pieces of history, alone or in a pack: %s', (message) => {
    expect(read(message)).toEqual({ refs: [], found: 2 });
  });

  it('reads the subject after the branch label of a commit on another branch', () => {
    const store = new Store(':memory:');
    store.docs.replaceSource(
      'git',
      [
        {
          kind: 'commit',
          source: 'git',
          locator: SHA,
          ts: T,
          text: commitHeadLine(SHA, '2026-01-10', 'Release 1.2.3', 'next'),
        },
      ],
      [],
    );
    expect(buildEpisodes(store)).toEqual([]);
  });

  it.each([
    'Bump the retry limit from 3 to 5',
    'Bump timeout from 3 to 5',
    'Bump lodash from 4.17.20 to 4.17.21 because the old one loses dates',
    'Prepare the export for the new format',
    'chore: drop the old queue',
    'Merge pull request #12 from x/y\nKeep one queue for both kinds of job.',
    'Release the lock before the write',
    'Update module loading to run in a worker',
    'Update dependency injection to use constructors',
    'fix(deps): pin the parser because 2.0 crashes on Windows',
    'Keep the queue open while it drains\nCo-authored-by: renovate[bot] <bot@example.invalid>',
    'Pin the action\ndependabot[bot] opened this.',
    'Update github/codeql-action action to v4.31.2',
    'build: switch to esbuild because the old step took a minute',
  ])('leave a change a person made: %s', (message) => {
    expect(read(message).refs.sort()).toEqual([`commit:${SHA.slice(0, 7)}`, `commit:${SHA2.slice(0, 7)}`]);
  });
});
