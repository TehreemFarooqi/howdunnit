import { tempDir } from '../../../../helpers/temp';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ClaudeCodeSource } from '../../../../../src/main/brain/index/sources/claude-code';
import {
  cleanPrompt,
  clipWords,
  unwrapNamedBlocks,
  type Exchange,
} from '../../../../../src/main/brain/index/sources/exchanges';
import type { SessionFile } from '../../../../../src/main/brain/index/sources/types';
import { Store } from '../../../../../src/main/brain/index/store';
import { syncProject } from '../../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../../helpers/fake-git';
import { encodeProjectPath } from '../../../../../src/main/brain/index/paths';
import { rawDb } from '../../../../helpers/raw-sql';

const P = 'C:\\work\\example';
let n = 0;
const rec = (o: Record<string, unknown>): string =>
  JSON.stringify({ cwd: P, timestamp: `2026-10-01T10:00:${String(++n % 60).padStart(2, '0')}Z`, uuid: `u${n}`, ...o });
const prompt = (text: string, extra: Record<string, unknown> = {}): string =>
  rec({ type: 'user', message: { content: text }, ...extra });
const say = (text: string): string => rec({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const use = (id: string, name: string, input: Record<string, unknown>): string =>
  rec({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
const result = (id: string, content: unknown, isError = false): string =>
  rec({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] } });

function file(lines: string[], extra: Partial<SessionFile> = {}): SessionFile {
  const dir = tempDir('exch-');
  const path = join(dir, 's1.jsonl');
  writeFileSync(path, lines.join('\n'));
  return { path, sessionId: 's1', size: 0, mtimeMs: 0, inProjectDir: true, ...extra };
}
const parse = (lines: string[], extra: Partial<SessionFile> = {}) =>
  new ClaudeCodeSource('C:\\nowhere').parse(file(lines, extra), [P]);

describe('exchanges from a session', () => {
  it('pairs a prompt with its final reply and keeps earlier text as progress', async () => {
    n = 0;
    const lines = [
      prompt('Why Postgres?'),
      say('Let me look.'),
      use('t1', 'Read', { file_path: 'a.ts' }),
      say('Checking the queue.'),
      use('t2', 'Grep', { pattern: 'x' }),
      result('t2', 'hit'),
      say('Because of SKIP LOCKED.'),
    ];
    const { exchanges } = await parse(lines);
    expect(exchanges).toHaveLength(1);
    const e = exchanges[0];
    expect(e.userText).toBe('Why Postgres?');
    expect(e.replyText).toBe('Because of SKIP LOCKED.');
    expect(e.progressText).toBe('Let me look.\n\nChecking the queue.');
    expect(e.userLocator).toBe('s1#u1');
    expect(e.replyLocator).toBe('s1#u7');
    expect(e.seq).toBe(0);
  });

  it('numbers exchanges in order', async () => {
    n = 0;
    const { exchanges } = await parse([prompt('first'), say('a'), prompt('second'), say('b')]);
    expect(exchanges.map((e) => [e.seq, e.userText, e.replyText])).toEqual([
      [0, 'first', 'a'],
      [1, 'second', 'b'],
    ]);
  });

  it('never puts thinking or tool results into an exchange', async () => {
    n = 0;
    const { exchanges } = await parse([
      prompt('hello'),
      rec({
        type: 'assistant',
        message: {
          content: [
            { type: 'thinking', thinking: 'MARKER-THINK' },
            { type: 'text', text: 'hi' },
            { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } },
          ],
        },
      }),
      result('t1', 'MARKER-RESULT'),
      say('done'),
    ]);
    expect(JSON.stringify(exchanges)).not.toContain('MARKER');
  });

  it('opens nothing for meta, compact summary, reminder-only and command-output-only prompts', async () => {
    n = 0;
    const { exchanges } = await parse([
      prompt('meta text', { isMeta: true }),
      prompt('summary text', { isCompactSummary: true }),
      prompt('<system-reminder>only a reminder</system-reminder>'),
      prompt('<local-command-stdout>output</local-command-stdout>'),
      prompt('<local-command-caveat>caveat</local-command-caveat>'),
      say('stray text'),
    ]);
    expect(exchanges).toEqual([]);
  });

  it('turns a slash command wrapper into "<name> <args>"', async () => {
    n = 0;
    const { exchanges } = await parse([
      prompt(
        '<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>PR 12</command-args>',
      ),
      say('ok'),
    ]);
    expect(exchanges[0].userText).toBe('/review PR 12');
  });

  it('marks an interruption on the open exchange and opens nothing', async () => {
    n = 0;
    const { exchanges } = await parse([
      prompt('do it'),
      use('t1', 'Bash', { command: 'sleep 9' }),
      rec({
        type: 'user',
        message: { content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] },
      }),
    ]);
    expect(exchanges).toHaveLength(1);
    expect(exchanges[0].flags).toContain('interrupted');
  });

  it('copes with a tool call that has no result: one exchange, empty reply', async () => {
    n = 0;
    const { exchanges } = await parse([prompt('run it'), use('t1', 'Bash', { command: 'ls' })]);
    expect(exchanges).toHaveLength(1);
    expect(exchanges[0].replyText).toBe('');
    expect(exchanges[0].replyLocator).toBe('');
  });

  it('gives zero exchanges for a session holding only an interruption', async () => {
    n = 0;
    const { exchanges } = await parse([prompt('[Request interrupted by user]')]);
    expect(exchanges).toEqual([]);
  });

  it('splits an AskUserQuestion into the asking exchange and a choice exchange', async () => {
    n = 0;
    const input = { questions: [{ question: 'Which store?', options: [{ label: 'A' }, { label: 'B' }] }] };
    const { exchanges } = await parse([
      prompt('pick one'),
      use('q1', 'AskUserQuestion', input),
      result('q1', 'User has answered: "Which store?"="A"'),
      say('Going with A.'),
    ]);
    expect(exchanges).toHaveLength(2);
    expect(exchanges[0].replyText).toBe('Asked: Which store? Options: A | B');
    expect(exchanges[1].userText).toBe('Chose: User has answered: "Which store?"="A"');
    expect(exchanges[1].flags).toEqual(['choice']);
    expect(exchanges[1].replyText).toBe('Going with A.');
    expect(exchanges[1].userLocator).toBe('s1#u3');
    expect(new Set(exchanges.map((e) => e.userLocator)).size).toBe(2);
  });

  it('splits an ExitPlanMode into proposal and approval or rejection', async () => {
    n = 0;
    const ok = await parse([
      prompt('plan it'),
      use('p1', 'ExitPlanMode', { plan: 'Step one' }),
      result('p1', 'User has approved your plan'),
      say('Starting.'),
    ]);
    expect(ok.exchanges[0].replyText).toBe('Proposed plan:\nStep one');
    expect(ok.exchanges[1]).toMatchObject({
      userText: 'Approved the plan.',
      flags: ['plan-approved'],
      replyText: 'Starting.',
    });
    const no = await parse([
      prompt('plan it'),
      use('p1', 'ExitPlanMode', { plan: 'Step one' }),
      result('p1', 'Needs more detail', true),
    ]);
    expect(no.exchanges[1]).toMatchObject({
      userText: 'Rejected the plan: Needs more detail',
      flags: ['plan-rejected'],
    });
    for (const r of [ok, no]) expect(new Set(r.exchanges.map((e) => e.userLocator)).size).toBe(r.exchanges.length);
  });

  it('produces no exchanges for a subagent file', async () => {
    n = 0;
    const lines = [
      prompt('sub task'),
      use('b1', 'Bash', { command: 'git commit -m x' }),
      result('b1', '[main 1a2b3c4] msg'),
      say('done'),
    ];
    const parsed = await parse(lines, { sessionId: 'agent-1', subagentOf: 'parent-1' });
    expect(parsed.exchanges).toEqual([]);
  });
});

const ex = (seq: number, user: string, reply = 'ok'): Exchange => ({
  seq,
  ts: 1000 + seq,
  userLocator: `s#u${seq}`,
  replyLocator: `s#r${seq}`,
  userText: user,
  replyText: reply,
  progressText: '',
  flags: [],
});

describe('exchange tables', () => {
  it('round-trips in order, finds words with full-text search, and is cleared by deleteSource', () => {
    const s = new Store(':memory:');
    s.history.replaceExchanges('src1', 's', [
      ex(1, 'second question about caching'),
      ex(0, 'first question about queues'),
    ]);
    expect(s.history.exchangesOf('s').map((e) => e.userText)).toEqual([
      'first question about queues',
      'second question about caching',
    ]);
    expect(s.history.exchangeByLocator('s#u1')).toMatchObject({
      session: 's',
      userText: 'second question about caching',
    });
    const db = rawDb(s);
    expect(
      (db.prepare("SELECT COUNT(*) AS n FROM exchanges_fts WHERE exchanges_fts MATCH 'caching'").get() as { n: number })
        .n,
    ).toBe(1);
    s.history.replaceExchanges('src1', 's', [ex(0, 'only one')]);
    expect(s.history.exchangesOf('s')).toHaveLength(1);
    expect(
      (db.prepare("SELECT COUNT(*) AS n FROM exchanges_fts WHERE exchanges_fts MATCH 'caching'").get() as { n: number })
        .n,
    ).toBe(0);
    s.docs.deleteSource('src1');
    expect(s.history.exchangesOf('s')).toEqual([]);
    expect((db.prepare('SELECT COUNT(*) AS n FROM exchanges').get() as { n: number }).n).toBe(0);
    expect(
      (db.prepare("SELECT COUNT(*) AS n FROM exchanges_fts WHERE exchanges_fts MATCH 'only'").get() as { n: number }).n,
    ).toBe(0);
    s.close();
  });
});

describe('exchanges in sync', () => {
  const setup = (lines: string[]) => {
    const base = tempDir('exch-sync-');
    const project = join(base, 'proj');
    const claude = join(base, 'claude');
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, 'a.ts'), 'export const a = 1;\n');
    const sessions = join(claude, 'projects', encodeProjectPath(project));
    mkdirSync(dirname(join(sessions, 'x')), { recursive: true });
    writeFileSync(
      join(sessions, 'sess-1.jsonl'),
      lines.map((l) => JSON.stringify({ ...JSON.parse(l), cwd: project })).join('\n'),
    );
    return { project, claude, db: join(base, 'idx', 'index.db') };
  };

  it('redacts a planted fake key in the prompt', async () => {
    n = 0;
    const secret = ['gh', 'p_', 'Zq8Wk3Lp9XvT2mNb5RyH7dFc1AeJ4uGs0123'].join('');
    const t = setup([prompt(`Use this token ${secret} to deploy`), say('ok')]);
    await syncProject({ git: fakeGit(), projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    const s = new Store(t.db);
    const rows = s.history.exchangesOf('sess-1');
    s.close();
    expect(rows).toHaveLength(1);
    expect(rows[0].userText).not.toContain(secret);
    expect(rows[0].userText).toContain('REDACTED');
  });

  it('stores a 20,000-character reply at no more than 8,000 characters', async () => {
    n = 0;
    const t = setup([prompt('tell me everything'), say('word '.repeat(4000))]);
    await syncProject({ git: fakeGit(), projectDir: t.project, dbPath: t.db, claudeDir: t.claude });
    const s = new Store(t.db);
    const rows = s.history.exchangesOf('sess-1');
    s.close();
    expect(rows[0].replyText.length).toBeLessThanOrEqual(8000);
    expect(rows[0].replyText.length).toBeGreaterThan(7900);
  });
});

describe('exchange locators and edge cases', () => {
  it('gives distinct userLocators to prompts from records without a uuid', async () => {
    n = 0;
    const { exchanges } = await parse([
      prompt('one', { uuid: undefined }),
      say('a'),
      prompt('two', { uuid: undefined }),
      say('b'),
    ]);
    expect(exchanges).toHaveLength(2);
    expect(new Set(exchanges.map((e) => e.userLocator)).size).toBe(2);
    expect(exchanges[1].userLocator).toBe(exchanges[0].userLocator + '~2');
  });

  it('keeps locators distinct when one record holds a choice result and typed text', async () => {
    n = 0;
    const input = { questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }] };
    const both = rec({
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'q1', content: 'A', is_error: false },
          { type: 'text', text: 'and also this' },
        ],
      },
    });
    const { exchanges } = await parse([prompt('pick'), use('q1', 'AskUserQuestion', input), both, say('ok')]);
    expect(exchanges.map((e) => e.userText)).toEqual(['pick', 'Chose: A', 'and also this']);
    expect(new Set(exchanges.map((e) => e.userLocator)).size).toBe(3);
  });

  it('puts an interruption that precedes a prompt in its record on the previous exchange', async () => {
    n = 0;
    const both = rec({
      type: 'user',
      message: {
        content: [
          { type: 'text', text: '[Request interrupted by user]' },
          { type: 'text', text: 'new request' },
        ],
      },
    });
    const { exchanges } = await parse([prompt('first'), say('working'), both, say('done')]);
    expect(exchanges.map((e) => [e.userText, e.flags])).toEqual([
      ['first', ['interrupted']],
      ['new request', []],
    ]);
  });

  it('does not cut a surrogate pair in half', () => {
    const s = 'ab' + String.fromCodePoint(0x1f600) + 'cd';
    for (const k of [2, 3]) {
      const out = clipWords(s, k);
      expect(/[\ud800-\udbff]$/.test(out)).toBe(false);
      expect(out.length).toBeLessThanOrEqual(k);
    }
    expect(clipWords('x' + String.fromCodePoint(0x1f600) + 'y', 2)).toBe('x');
  });

  it('cleans a 260 KB prompt of unclosed opening tags without going quadratic', () => {
    const unclosed = '  <timestamp tz="utc">\n'.repeat(13_000);
    const raw = `<timestamp>noon</timestamp>\n<user_query>Why SKIP LOCKED?</user_query>\n${unclosed}`;
    expect(raw.length).toBeGreaterThan(260_000);
    const start = performance.now();
    const unwrapped = unwrapNamedBlocks(raw, ['user_query']);
    const cleaned = cleanPrompt(unwrapped, ['timestamp', 'system_notification']);
    const elapsedMs = performance.now() - start;
    expect(cleaned.text).toContain('Why SKIP LOCKED?');
    expect(cleaned.text).not.toContain('noon');
    expect(elapsedMs).toBeLessThan(500);
  });
});
