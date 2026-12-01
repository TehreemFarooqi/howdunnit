import { describe, expect, it } from 'vitest';
import type { Exchange } from '../../../../src/main/brain/index/sources/exchanges';
import { Store, type FileIndexInput } from '../../../../src/main/brain/index/store';
import { buildEpisodes } from '../../../../src/main/brain/understand/episodes';
import type { Topic, TopicFile } from '../../../../src/main/brain/model/topic';

const T = Date.UTC(2026, 0, 10, 12, 0, 0);
const MIN = 60_000;
const sha = (n: number): string => (n + 0x10000).toString(16).padEnd(40, '0');
const BODY = 'We chose to keep this behaviour because the other option was slower. '.repeat(4);

const fileInput = (rel: string): FileIndexInput => ({
  path: `/p/${rel}`,
  rel,
  lang: 'typescript',
  role: 'code',
  method: 'regex',
  lines: 5,
  pathTokens: rel,
  symbolTokens: '',
  symbols: [],
  imports: [],
});
const topic = (id: string, importance: number, over: Partial<Topic> = {}): Topic => ({
  id,
  kind: 'functionality',
  parent: null,
  title: id,
  summary: '',
  importance,
  aliases: [],
  depth: 0,
  status: 'planned',
  updatedAt: 0,
  ...over,
});
const tf = (topicId: string, rel: string): TopicFile => ({ topicId, rel, role: 'core' });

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
function addSession(store: Store, session: string, rows: Exchange[]): void {
  store.history.replaceExchanges(`/h/${session}.jsonl`, session, rows);
  store.files.putFile({
    path: `/h/${session}.jsonl`,
    kind: 'session',
    size: 1,
    mtimeMs: 1,
    present: true,
    info: JSON.stringify({ sessionId: session, included: true, firstTs: rows[0].ts, lastTs: rows[rows.length - 1].ts }),
  });
}
/** A commit with a long body (its own episode, signal 2) that touches the given files. */
function commits(store: Store, list: Array<{ n: number; ts?: number; files: string[]; subject?: string }>): void {
  store.docs.replaceSource(
    'git',
    list.map((c) => ({
      kind: 'commit' as const,
      source: 'git',
      locator: sha(c.n),
      ts: c.ts ?? T + c.n * MIN,
      text: `Commit ${sha(c.n).slice(0, 7)} (2026-01-10): ${c.subject ?? 'Change'} ${c.n}\n${BODY}`,
    })),
    list.flatMap((c) => c.files.map((path) => ({ sha: sha(c.n), path }))),
  );
}
const idOf = (n: number): string => `commit:${sha(n)}`;

describe('episode tiers with a map', () => {
  function withMap(): Store {
    const store = new Store(':memory:');
    for (const rel of ['src/pay.ts', 'src/misc.ts', 'src/none.ts']) store.fileTable.replaceFileIndex(fileInput(rel));
    store.topics.replaceMap(
      [
        topic('pay', 5, { title: 'Payments', aliases: ['billing run', 'inv'] }),
        topic('misc', 2, { title: 'Misc helpers', aliases: [] }),
      ],
      [tf('pay', 'src/pay.ts'), tf('misc', 'src/misc.ts')],
      [],
    );
    return store;
  }

  it('reads an episode of an importance-5 topic before a higher-signal episode that touches no topic', () => {
    const store = withMap();
    commits(store, [{ n: 1, files: ['src/pay.ts'] }]);
    addSession(store, 'sx', [exchange('sx', 0, T, 'Which way?', 'Either.', ['choice'])]);
    const eps = buildEpisodes(store);
    expect(eps.map((e) => [e.kind, e.tier])).toEqual([
      ['commit', 1],
      ['discussion', 3],
    ]);
    expect(eps[1].signal).toBeGreaterThan(eps[0].signal);
  });

  it('puts a topic of importance 3 or less in tier 2, ordered after tier 1 and before tier 3, then by signal, newest, id', () => {
    const store = withMap();
    commits(store, [
      { n: 1, ts: T, files: ['src/none.ts'] },
      { n: 2, ts: T + MIN, files: ['src/misc.ts'] },
      { n: 3, ts: T + 2 * MIN, files: ['src/pay.ts'] },
      { n: 4, ts: T + 3 * MIN, files: ['src/none.ts'] },
    ]);
    const eps = buildEpisodes(store);
    expect(eps.map((e) => [e.id, e.tier])).toEqual([
      [idOf(3), 1],
      [idOf(2), 2],
      [idOf(4), 3],
      [idOf(1), 3],
    ]);
  });

  it('puts an episode in a topic tier when the title or a long enough alias is in its text as whole words', () => {
    const store = withMap();
    addSession(store, 'a', [exchange('a', 0, T, 'The BILLING RUN is slow', 'Yes', ['choice'])]);
    addSession(store, 'b', [exchange('b', 0, T + MIN, 'Payments must stay exact', 'Yes', ['choice'])]);
    addSession(store, 'c', [exchange('c', 0, T + 2 * MIN, 'The prepayments job is slow', 'Yes', ['choice'])]);
    const tier = Object.fromEntries(buildEpisodes(store).map((e) => [e.id.split(':')[1], e.tier]));
    expect(tier).toEqual({ a: 1, b: 1, c: 3 });
  });

  it('does not match an alias shorter than 4 characters', () => {
    const store = withMap();
    addSession(store, 'a', [exchange('a', 0, T, 'Send the inv today', 'ok', ['choice'])]);
    expect(buildEpisodes(store)[0].tier).toBe(3);
  });

  it('uses the strongest topic an episode touches and ignores dropped topics', () => {
    const store = withMap();
    store.topics.replaceMap(
      [
        topic('pay', 5, { title: 'Payments' }),
        topic('misc', 2, { title: 'Misc helpers' }),
        topic('gone', 5, { title: 'Retired thing', status: 'dropped' }),
      ],
      [tf('pay', 'src/pay.ts'), tf('misc', 'src/misc.ts'), tf('gone', 'src/none.ts')],
      [],
    );
    commits(store, [
      { n: 1, files: ['src/misc.ts', 'src/pay.ts'] },
      { n: 2, files: ['src/none.ts'] },
    ]);
    expect(buildEpisodes(store).map((e) => [e.id, e.tier])).toEqual([
      [idOf(1), 1],
      [idOf(2), 3],
    ]);
  });
});

describe('episode tiers with no map', () => {
  it('sets tier 1 when a file is in the top 30% of code files by rank, and tier 3 otherwise', () => {
    const store = new Store(':memory:');
    const ids = new Map<string, number>();
    const rels = Array.from({ length: 10 }, (_, i) => `src/f${i}.ts`);
    for (const rel of rels) ids.set(rel, store.fileTable.replaceFileIndex(fileInput(rel)));
    store.fileTable.setRanks(new Map(rels.map((rel, i) => [ids.get(rel)!, 10 - i] as const)));
    commits(store, [
      { n: 1, files: ['src/f2.ts'] }, // rank 8, third of 10: in the top 3
      { n: 2, files: ['src/f3.ts'] }, // fourth: out
      { n: 3, files: ['src/gone.ts'] }, // not indexed
    ]);
    const tier = Object.fromEntries(buildEpisodes(store).map((e) => [e.id, e.tier]));
    expect(tier).toEqual({ [idOf(1)]: 1, [idOf(2)]: 3, [idOf(3)]: 3 });
  });

  it('gives a discussion tier 3 whatever its text says', () => {
    const store = new Store(':memory:');
    store.fileTable.replaceFileIndex(fileInput('src/a.ts'));
    addSession(store, 'a', [exchange('a', 0, T, 'Payments', 'ok', ['choice'])]);
    expect(buildEpisodes(store)[0].tier).toBe(3);
  });
});
