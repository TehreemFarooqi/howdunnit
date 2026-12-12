import { tempDir } from '../../../../helpers/temp';
import { describe, it, expect } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ClaudeCodeSource } from '../../../../../src/main/brain/index/sources/claude-code';
import type { SessionFile } from '../../../../../src/main/brain/index/sources/types';
import { SECRET_MARK } from '../../../../../src/main/brain/index/sources/constants';

const P = 'C:\\work\\example';
let n = 0;
const rec = (o: Record<string, unknown>) =>
  JSON.stringify({ cwd: P, timestamp: '2026-10-01T10:00:00Z', uuid: `u${++n}`, ...o });

function file(lines: string[], extra: Partial<SessionFile> = {}): SessionFile {
  const dir = tempDir('cc-parse-');
  const path = join(dir, 's1.jsonl');
  writeFileSync(path, lines.join('\n'));
  return { path, sessionId: 's1', size: 0, mtimeMs: 0, inProjectDir: true, ...extra };
}

const parse = (f: SessionFile) => new ClaudeCodeSource('C:\\nowhere').parse(f, [P]);

describe('ClaudeCodeSource.parse', () => {
  it('pairs each tool call with its result into one action, ignoring the duplicated toolUseResult', async () => {
    const { docs } = await parse(
      file([
        rec({
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 't1',
                name: 'Bash',
                input: { command: 'python scripts/ship.py --env prod', description: 'Deploy to production' },
              },
            ],
          },
        }),
        rec({
          type: 'user',
          message: {
            content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Deployed build 4512', is_error: false }],
          },
          toolUseResult: { stdout: 'DUPLICATE-OUTPUT' },
        }),
      ]),
    );
    const actions = docs.filter((d) => d.kind === 'action');
    expect(actions).toHaveLength(1);
    expect(actions[0].text).toBe(
      'Bash: Deploy to production\n$ python scripts/ship.py --env prod\n→ Deployed build 4512',
    );
    expect(docs.some((d) => d.text.includes('DUPLICATE-OUTPUT'))).toBe(false);
  });

  it('keeps messages, compaction summaries and the latest title; skips meta, images and request blobs', async () => {
    const { docs, title } = await parse(
      file([
        rec({
          type: 'user',
          message: { content: 'Why did we move off Redis?<system-reminder>noise</system-reminder>' },
        }),
        rec({
          type: 'assistant',
          message: {
            content: [
              { type: 'text', text: 'Redis lost jobs on failover.' },
              { type: 'thinking', thinking: '' },
            ],
          },
        }),
        rec({ type: 'user', isMeta: true, message: { content: 'Base directory for this skill' } }),
        rec({ type: 'user', message: { content: [{ type: 'image', source: {} }] } }),
        rec({ type: 'user', isCompactSummary: true, message: { content: 'Summary: queue moved to Postgres.' } }),
        rec({ type: 'api-request-blob', message: { content: [{ type: 'text', text: 'REQUEST-BLOB' }] } }),
        rec({ type: 'ai-title', aiTitle: 'Old title' }),
        rec({ type: 'custom-title', customTitle: 'Queue migration' }),
      ]),
    );
    expect(docs.map((d) => [d.kind, d.text])).toEqual([
      ['message', 'User: Why did we move off Redis?'],
      ['message', 'Assistant: Redis lost jobs on failover.'],
      ['summary', 'Summary: queue moved to Postgres.'],
      ['title', 'Session: Queue migration'],
    ]);
    expect(title).toBe('Queue migration');
  });

  it('keeps a timestamp tag and a system notification in a Claude prompt', async () => {
    const raw =
      '<timestamp>noon</timestamp>\n<system_notification>ping</system_notification>\n<user_query>keep this</user_query>\nKeep the tags.';
    const parsed = await parse(
      file([
        rec({ type: 'user', message: { content: raw } }),
        rec({ type: 'assistant', message: { content: [{ type: 'text', text: 'Noted.' }] } }),
      ]),
    );
    const docs = parsed.docs.map((doc) => doc.text).join('\n');
    const prompt = parsed.exchanges.map((row) => row.userText).join('\n');
    expect(docs).toContain('<timestamp>noon</timestamp>');
    expect(docs).toContain('<system_notification>ping</system_notification>');
    expect(prompt).toContain('<timestamp>noon</timestamp>');
    expect(prompt).toContain('<system_notification>ping</system_notification>');
    expect(docs).toContain('<user_query>keep this</user_query>');
    expect(prompt).toContain('<user_query>keep this</user_query>');
    expect(prompt).toContain('Keep the tags.');
  });

  it('keeps a system notification in the middle of a Claude session on its own exchange', async () => {
    const notice = '<system_notification>The user switched files.</system_notification>';
    const parsed = await parse(
      file([
        rec({ type: 'user', message: { content: 'Why did we move off Redis?' } }),
        rec({ type: 'assistant', message: { content: [{ type: 'text', text: 'Redis lost jobs.' }] } }),
        rec({ type: 'user', message: { content: notice } }),
        rec({ type: 'assistant', message: { content: [{ type: 'text', text: 'Noted the switch.' }] } }),
      ]),
    );
    expect(parsed.exchanges).toHaveLength(2);
    expect(parsed.exchanges[0]?.replyText).toBe('Redis lost jobs.');
    expect(parsed.exchanges[1]?.userText).toContain(notice);
    expect(parsed.exchanges[1]?.replyText).toBe('Noted the switch.');
  });

  it('does not index thinking blocks', async () => {
    const { docs } = await parse(
      file([
        rec({
          type: 'assistant',
          message: {
            content: [
              { type: 'thinking', thinking: 'MUSING-123 maybe Redis?' },
              { type: 'text', text: 'We use Postgres.' },
            ],
          },
        }),
      ]),
    );
    expect(docs.some((d) => d.text.includes('MUSING-123'))).toBe(false);
    expect(docs.map((d) => d.text)).toContain('Assistant: We use Postgres.');
  });

  it('keeps only the tool name and description of a call on a file outside the project', async () => {
    const use = (id: string, name: string, input: Record<string, unknown>) =>
      rec({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
    const result = (id: string, content: string) =>
      rec({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } });
    const { docs } = await parse(
      file([
        use('t1', 'Read', { file_path: 'D:\\other\\secret-plan.md' }),
        result('t1', 'OTHER-CONTENT from another project'),
        use('t2', 'Bash', { command: 'cat "D:\\other\\x.txt"', description: 'Look at the other repo' }),
        result('t2', 'MORE-OTHER-CONTENT'),
        use('t3', 'Bash', { command: 'npm test', description: 'Run the tests' }),
        result('t3', '12 passed'),
        use('t4', 'Bash', { command: `cd "${P}" && git log -1` }),
        result('t4', 'commit abc'),
      ]),
    );
    const texts = docs.filter((d) => d.kind === 'action').map((d) => d.text);
    expect(texts).toEqual([
      'Read\n[outside this project: not indexed]',
      'Bash: Look at the other repo\n[outside this project: not indexed]',
      'Bash: Run the tests\n$ npm test\n→ 12 passed',
      `Bash\n$ cd "${P}" && git log -1\n→ commit abc`,
    ]);
  });

  it('checks every path-like input, not only file_path, and keeps Claude Code’s own plan file', async () => {
    const use = (id: string, name: string, input: Record<string, unknown>, cwd = P) =>
      rec({ cwd, type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
    const result = (id: string, content: string) =>
      rec({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } });
    const { docs } = await parse(
      file([
        use('t1', 'Glob', { pattern: 'D:/other/**/*.md' }),
        result('t1', 'D:\\other\\clients\\contract.md'),
        use('t2', 'mcp__fs__read_text_file', { filePath: 'D:\\other\\x.md' }),
        result('t2', 'OTHER-1'),
        use('t3', 'mcp__fs__read_multiple_files', { paths: ['D:\\other\\a.md'] }),
        result('t3', 'OTHER-2'),
        use('t4', 'mcp__ide__getDiagnostics', { uri: 'file:///d:/other/x.ts' }),
        result('t4', 'OTHER-3'),
        use('t5', 'ExitPlanMode', {
          plan: 'Ship the queue on Postgres',
          planFilePath: 'C:\\Users\\x\\.claude\\plans\\p.md',
        }),
        result('t5', 'approved'),
        use(
          't6',
          'Read',
          { file_path: 'C:\\Users\\x\\AppData\\Local\\Temp\\claude\\C--work-example-web\\s1\\scratchpad\\probe.txt' },
          `${P}\\web`,
        ),
        result('t6', 'PROBE-RESULT 42'),
        use('t7', 'PowerShell', { command: 'findstr /s /i "TODO" *.ts', description: 'Find TODOs in the project' }),
        result('t7', 'src\\a.ts:3:// TODO'),
      ]),
    );
    const texts = docs.filter((d) => d.kind === 'action').map((d) => d.text);
    expect(texts.slice(0, 4)).toEqual([
      'Glob\n[outside this project: not indexed]',
      'mcp__fs__read_text_file\n[outside this project: not indexed]',
      'mcp__fs__read_multiple_files\n[outside this project: not indexed]',
      'mcp__ide__getDiagnostics\n[outside this project: not indexed]',
    ]);
    expect(texts[4]).toContain('Ship the queue on Postgres');
    expect(texts[5]).toContain('PROBE-RESULT 42');
    expect(texts[6]).toContain('src\\a.ts:3:// TODO');
  });

  it('reads another session’s scratch files only while the project’s Claude Code folder name is not shared', async () => {
    const scratch = 'C:\\Users\\x\\AppData\\Local\\Temp\\claude\\C--work-example\\other-sid\\scratchpad\\a.txt';
    const lines = [
      rec({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: scratch } }] },
      }),
      rec({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'SCRATCH-OUT' }] } }),
    ];
    const src = new ClaudeCodeSource('C:\\nowhere');
    const free = await src.parse(file(lines), [P]);
    const shared = await src.parse(file(lines), [P], { sharedNames: ['c--work-example'] });
    expect(free.docs.map((d) => d.text).join()).toContain('SCRATCH-OUT');
    expect(shared.docs.map((d) => d.text).join()).not.toContain('SCRATCH-OUT');
  });

  it('counts unknown record types and unreadable lines, including a half-written last line', async () => {
    const p = await parse(
      file([
        rec({ type: 'future-thing' }),
        rec({ type: 'user', message: { content: 'still indexed' } }),
        '{"type":"user","cwd":"C:\\\\work',
      ]),
    );
    expect(p.unknownTypes).toEqual({ 'future-thing': 1 });
    expect(p.malformedLines).toBe(1);
    expect(p.docs.map((d) => d.text)).toEqual(['User: still indexed']);
  });

  it('counts unknown record types named like properties every object has', async () => {
    const p = await parse(
      file([
        rec({ type: 'constructor' }),
        rec({ type: 'constructor' }),
        rec({ type: 'toString' }),
        rec({ type: '__proto__' }),
      ]),
    );
    expect(Object.entries(p.unknownTypes)).toEqual([
      ['constructor', 2],
      ['toString', 1],
      ['__proto__', 1],
    ]);
  });

  it('records every working folder the session used, once each', async () => {
    const p = await parse(
      file([
        rec({ type: 'user', message: { content: 'a' } }),
        rec({ type: 'user', cwd: 'c:\\Work\\EXAMPLE', message: { content: 'b' } }),
        rec({ type: 'user', cwd: 'C:\\work\\example\\scripts', message: { content: 'c' } }),
      ]),
    );
    expect(p.cwds).toEqual([P, 'C:\\work\\example\\scripts']);
    expect(p.firstTs).toBe(Date.parse('2026-10-01T10:00:00Z'));
  });

  it('redacts a key before clipping a long tool result, so no key line survives in the kept tail', async () => {
    const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let x = 11;
    const body = Array.from({ length: 30 }, () =>
      Array.from({ length: 64 }, () => abc[((x = (Math.imul(x, 1103515245) + 12345) >>> 0) >>> 24) & 63]).join(''),
    );
    const key = [
      ['-----BEGIN ', 'RSA PRIVATE KEY-----'].join(''),
      ...body,
      ['-----END ', 'RSA PRIVATE KEY-----'].join(''),
    ].join('\n');
    // The kept tail (last 500 characters) starts exactly at the key's last two body lines.
    const result = `${'x'.repeat(1600)}\n${key}\n${'y'.repeat(340)}`;
    const { docs } = await parse(
      file([
        rec({
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 't9',
                name: 'Read',
                input: { file_path: 'C:\\work\\example\\deploy\\notes.txt' },
              },
            ],
          },
        }),
        rec({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't9', content: result }] } }),
      ]),
    );
    const all = docs.map((d) => d.text).join('\n');
    for (const line of body) expect(all).not.toContain(line);
  });

  it('never stores what a tool read from or wrote to a secret file', async () => {
    const hook = ['https://hooks.example.test/', 'T0/B0/abcdefXYZ'].join('');
    const { docs } = await parse(
      file([
        rec({
          type: 'assistant',
          message: {
            content: [{ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: 'C:\\work\\example\\.env' } }],
          },
        }),
        rec({
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'r1', content: `TEAM_CHANNEL_HOOK=${hook}` }] },
        }),
        rec({
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'w1',
                name: 'Write',
                input: { file_path: 'C:\\work\\example\\.env.local', content: `HOOK=${hook}` },
              },
            ],
          },
        }),
        rec({
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'w1', content: 'File written' }] },
        }),
        rec({
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'b1',
                name: 'Bash',
                input: { command: 'cat .env', description: 'Show settings' },
              },
            ],
          },
        }),
        rec({
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'b1', content: `TEAM_CHANNEL_HOOK=${hook}` }] },
        }),
      ]),
    );
    const actions = docs.filter((d) => d.kind === 'action');
    expect(actions).toHaveLength(3);
    expect(actions.map((d) => d.text).join('\n')).not.toContain('hooks.example.test');
    expect(actions[0].text).toContain(SECRET_MARK);
    expect(actions[2].text).toContain('.env');
  });

  it('keeps secret-file content out of shell commands, search results and folder listings', async () => {
    const hook = ['https://hooks.example.test/', 'T0/B0/abcdefXYZ'].join('');
    const { docs } = await parse(
      file([
        rec({
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'e1',
                name: 'Bash',
                input: { command: `echo "TEAM_CHANNEL_HOOK=${hook}" > .env` },
              },
            ],
          },
        }),
        rec({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'e1', content: '' }] } }),
        rec({
          type: 'assistant',
          message: {
            content: [
              { type: 'tool_use', id: 'g1', name: 'Grep', input: { pattern: 'HOOK', path: 'C:\\work\\example' } },
            ],
          },
        }),
        rec({
          type: 'user',
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'g1',
                content: `C:\\work\\example\\.env:1:TEAM_CHANNEL_HOOK=${hook}\nC:\\work\\example\\src\\a.ts:3:const HOOK = process.env.HOOK`,
              },
            ],
          },
        }),
        rec({
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'g2',
                name: 'Grep',
                input: { pattern: 'HOOK', path: 'C:\\work\\example', '-C': 1 },
              },
            ],
          },
        }),
        rec({
          type: 'user',
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'g2',
                content: `C:\\work\\example\\.env-2-TEAM_CHANNEL_HOOK=${hook}\nC:\\work\\example\\.env\n3:TEAM_CHANNEL_HOOK=${hook}`,
              },
            ],
          },
        }),
        rec({
          type: 'assistant',
          message: { content: [{ type: 'tool_use', id: 'g3', name: 'Grep', input: { pattern: 'HOOK', '-C': 1 } }] },
        }),
        rec({
          type: 'user',
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'g3',
                content: `C:\\work\\Example Inc\\backup-2024-01\\.env-3-TEAM_CHANNEL_HOOK=${hook}`,
              },
            ],
          },
        }),
        rec({
          type: 'assistant',
          message: { content: [{ type: 'tool_use', id: 'l1', name: 'LS', input: { path: 'C:\\Users\\dev\\.ssh' } }] },
        }),
        rec({
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'l1', content: 'id_work\nknown_hosts' }] },
        }),
      ]),
    );
    const all = docs.map((d) => d.text).join('\n');
    expect(all).not.toContain('hooks.example.test');
    expect(all).toContain('[output not indexed: it quotes a secret file]');
    expect(all).not.toContain('id_work');
  });

  it('never keeps half a token cut off at the edge of the redacted window', async () => {
    const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let x = 3;
    const keyBlock = () =>
      [
        ['-----BEGIN ', 'RSA PRIVATE KEY-----'].join(''),
        ...Array.from({ length: 25 }, () =>
          Array.from({ length: 64 }, () => abc[((x = (Math.imul(x, 1103515245) + 12345) >>> 0) >>> 24) & 63]).join(''),
        ),
        ['-----END ', 'RSA PRIVATE KEY-----'].join(''),
      ].join('\n');
    // Five keys shrink to markers, pulling whatever sits at the 9,200-character cut into the kept 1,200 characters.
    const keys = Array.from({ length: 5 }, keyBlock).join('\n');
    const token = ['sk-', 'proj-', 'Edge9Cut'.repeat(5)].join('');
    const content = `${keys}\n${' '.repeat(9187 - keys.length)}${token}`; // the cut at 9,200 keeps its first 12 characters
    const { docs } = await parse(
      file([
        rec({
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'w9',
                name: 'Write',
                input: { file_path: 'C:\\work\\example\\notes.md', content },
              },
            ],
          },
        }),
        rec({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'w9', content: 'ok' }] } }),
      ]),
    );
    expect(docs.map((d) => d.text).join('\n')).not.toContain(token.slice(0, 12));
  });

  it('drops a long search output whose secret-file heading sits in the part that is not kept', async () => {
    const hook = ['https://hooks.example.test/', 'T0/B0/abcdefXYZ'].join('');
    const normal = Array.from({ length: 500 }, (_, i) => `C:\\work\\example\\src\\a.ts:${i}:const x${i} = ${i};`).join(
      '\n',
    );
    const secret = Array.from({ length: 300 }, (_, i) => `${i}:TEAM_CHANNEL_HOOK_${i}=${hook}`).join('\n');
    const { docs } = await parse(
      file([
        rec({
          type: 'assistant',
          message: {
            content: [{ type: 'tool_use', id: 'g9', name: 'Grep', input: { pattern: 'x', '--heading': true } }],
          },
        }),
        rec({
          type: 'user',
          message: {
            content: [
              { type: 'tool_result', tool_use_id: 'g9', content: `${normal}\nC:\\work\\example\\.env\n${secret}` },
            ],
          },
        }),
      ]),
    );
    expect(docs.map((d) => d.text).join('\n')).not.toContain('hooks.example.test');
  });

  it('reads a subagent run and its description', async () => {
    const dir = join(tempDir('cc-sub-'), 'parent-1', 'subagents');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'agent-a1.jsonl'),
      rec({ type: 'assistant', message: { content: [{ type: 'text', text: 'Checked leap years.' }] } }),
    );
    writeFileSync(
      join(dir, 'agent-a1.meta.json'),
      JSON.stringify({ agentType: 'general-purpose', description: 'Check proration edge cases' }),
    );
    const p = await parse({
      path: join(dir, 'agent-a1.jsonl'),
      sessionId: 'agent-a1',
      subagentOf: 'parent-1',
      size: 0,
      mtimeMs: 0,
      inProjectDir: true,
    });
    expect(p.docs.map((d) => d.text)).toEqual([
      'Assistant: Checked leap years.',
      'Subagent (general-purpose): Check proration edge cases',
    ]);
    expect(p.docs[0].locator.startsWith('parent-1/agent-a1#')).toBe(true);
  });

  it('uses the good fields of a line whose other fields have the wrong type, and counts each such line once', async () => {
    const lines = [
      rec({ type: 'user', message: { content: 'Why did we move off Redis?' } }),
      rec({ type: 'user', message: { content: [{ type: 'text', text: 7 }] } }),
      rec({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id: 9, name: { x: 1 }, input: { command: 'ls' } }] },
      }),
      rec({ type: 'user', uuid: 42, message: { content: 'uuid was a number' } }),
      rec({ type: 'ai-title', aiTitle: ['not', 'a', 'title'] }),
      rec({ type: 'user', timestamp: 12345, message: { content: 'timestamp was a number' } }),
      rec({ type: 'user', message: { content: [null, 7, 'text', { type: 'text', text: 'kept beside junk' }] } }),
      rec({ type: 'assistant', message: { content: [{ type: 'text', text: 'Redis lost jobs on failover.' }] } }),
      '7',
    ];
    const p = await parse(file(lines));
    expect(p.docs.map((d) => d.text)).toEqual([
      'User: Why did we move off Redis?',
      'User: uuid was a number',
      'User: timestamp was a number',
      'User: kept beside junk',
      'Assistant: Redis lost jobs on failover.',
    ]);
    expect(p.title).toBeUndefined();
    // Six lines had a field to drop, and the bare number is not a record at all.
    expect(p.malformedLines).toBe(7);
  });

  it('gives a line with only well-typed fields exactly the docs it had before narrowing', async () => {
    const p = await parse(file([rec({ type: 'user', message: { content: [null, { type: 'text', text: 'one' }] } })]));
    expect(p.malformedLines).toBe(1);
    const q = await parse(file([rec({ type: 'user', message: { content: [{ type: 'text', text: 'one' }] } })]));
    expect(q.malformedLines).toBe(0);
    expect(q.docs.map((d) => d.text)).toEqual(p.docs.map((d) => d.text));
  });

  it.each([
    ['isMeta', { isMeta: 'yes' }],
    ['isCompactSummary', { isCompactSummary: 1 }],
    ['isVisibleInTranscriptOnly', { isVisibleInTranscriptOnly: {} }],
  ])('still skips a record whose %s flag has the wrong type, and counts the line', async (_name, flag) => {
    const p = await parse(
      file([
        rec({ type: 'user', ...flag, message: { content: 'INJECTED-TEXT' } }),
        rec({ type: 'assistant', message: { content: [{ type: 'text', text: 'Reply.' }] } }),
      ]),
    );
    expect(p.docs.map((d) => d.text).join(' ')).not.toContain('User: INJECTED-TEXT');
    expect(p.exchanges).toHaveLength(0);
    expect(p.malformedLines).toBe(1);
  });

  it.each([{ kind: 5 }, { kind: null }, { kind: {} }])(
    'does not take a prompt with origin %j for one typed by a person',
    async (origin) => {
      const p = await parse(
        file([
          rec({ type: 'user', origin, message: { content: 'MACHINE-WRITTEN question' } }),
          rec({ type: 'assistant', message: { content: [{ type: 'text', text: 'Reply.' }] } }),
        ]),
      );
      expect(p.exchanges).toHaveLength(0);
    },
  );

  it('shows no subagent title for a meta file whose fields are not strings', async () => {
    const dir = join(tempDir('cc-sub-'), 'parent-1', 'subagents');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'agent-a1.jsonl'),
      rec({ type: 'assistant', message: { content: [{ type: 'text', text: 'Checked.' }] } }),
    );
    writeFileSync(join(dir, 'agent-a1.meta.json'), JSON.stringify({ agentType: 7, description: {} }));
    const p = await parse({
      path: join(dir, 'agent-a1.jsonl'),
      sessionId: 'agent-a1',
      subagentOf: 'parent-1',
      size: 0,
      mtimeMs: 0,
      inProjectDir: true,
    });
    expect(p.docs.map((d) => d.text)).toEqual(['Assistant: Checked.']);
  });
});
