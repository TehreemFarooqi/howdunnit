import { describe, expect, it } from 'vitest';
import { buildEpisodes, exchangeSignal } from '../../../../src/main/brain/understand/episodes';
import type { Exchange } from '../../../../src/main/brain/index/sources/exchanges';
import { Store } from '../../../../src/main/brain/index/store';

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
