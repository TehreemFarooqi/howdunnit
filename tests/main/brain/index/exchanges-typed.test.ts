import { tempDir } from '../../../helpers/temp';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { encodeProjectPath } from '../../../../src/main/brain/index/paths';
import { ClaudeCodeSource } from '../../../../src/main/brain/index/sources/claude-code';
import { PASTE_MARK } from '../../../../src/main/brain/index/sources/exchanges';
import type { SessionFile } from '../../../../src/main/brain/index/sources/types';
import { Store } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import { exchangeSignal } from '../../../../src/main/brain/understand/episodes';

// Exchanges hold only what a person typed. Every fixture below is synthetic: it has the shape of
// what the harness injects, with made-up content.

const P = 'C:\\work\\example';
let n = 0;
const rec = (o: Record<string, unknown>): string =>
  JSON.stringify({ cwd: P, timestamp: `2026-10-01T10:00:${String(++n % 60).padStart(2, '0')}Z`, uuid: `u${n}`, ...o });
const prompt = (text: string, extra: Record<string, unknown> = {}): string =>
  rec({ type: 'user', message: { content: text }, ...extra });
const say = (text: string): string => rec({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const use = (id: string, name: string, input: Record<string, unknown>): string =>
  rec({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });

function file(lines: string[]): SessionFile {
  const dir = tempDir('exch-typed-');
  const path = join(dir, 's1.jsonl');
  writeFileSync(path, lines.join('\n'));
  return { path, sessionId: 's1', size: 0, mtimeMs: 0, inProjectDir: true };
}
const parse = (lines: string[]) => new ClaudeCodeSource('C:\\nowhere').parse(file(lines), [P]);

describe('typed prompts only', () => {
  const injected: Array<[string, string]> = [
    [
      'a task notification',
      '<task-notification>\n<task-id>t9</task-id>\n<status>completed</status>\n<summary>made-up job finished</summary>\n</task-notification>',
    ],
    ['a browser instruction', '<browser_instruction>\nMade-up rules for driving a page.\n</browser_instruction>'],
    ['an opened-file notice', '<ide_opened_file>The user opened the file /made/up/a.ts in the IDE.</ide_opened_file>'],
    ['an editor selection', '<ide_selection>The user selected lines 1 to 2 from /made/up/a.ts.</ide_selection>'],
    ['a command output wrapper', '<local-command-stdout>made-up output</local-command-stdout>'],
    ['a system notice', '<system-notice>This is not user input. Made-up notice.</system-notice>'],
  ];

  it.each(injected)('opens nothing for %s alone, and counts it as injected', async (_name, block) => {
    n = 0;
    const out = await parse([prompt(block), say('stray')]);
    expect(out.exchanges).toEqual([]);
    expect(out.exchangeDrops?.injected).toBe(1);
  });

  it.each(injected)('keeps only the typed line when %s sits around it', async (_name, block) => {
    n = 0;
    const { exchanges } = await parse([prompt(`${block}\nWhy is the queue in Postgres?`), say('Because of locking.')]);
    expect(exchanges.map((e) => e.userText)).toEqual(['Why is the queue in Postgres?']);
  });

  it('keeps a typed sentence that names an always-removed tag when it holds no block', async () => {
    n = 0;
    const text =
      'Why does the <system-reminder> tag show up at the end of my prompt, and is local-command-stdout part of it?';
    const { exchanges } = await parse([prompt(text), say('It is injected.')]);
    expect(exchanges.map((e) => e.userText)).toEqual([text]);
  });

  it('removes an injected block that is one text block among several in a record', async () => {
    n = 0;
    const content = [
      { type: 'text', text: '<ide_opened_file>made-up</ide_opened_file>' },
      { type: 'text', text: 'Rename the helper' },
    ];
    const { exchanges } = await parse([rec({ type: 'user', message: { content } }), say('done')]);
    expect(exchanges.map((e) => e.userText)).toEqual(['Rename the helper']);
  });

  it('keeps a typed sentence that merely mentions a tag name', async () => {
    n = 0;
    const text = 'Why does a <task-notification> tag show up in the log, and what is </task-notification> for?';
    const { exchanges } = await parse([prompt(text), say('It is injected.')]);
    expect(exchanges.map((e) => e.userText)).toEqual([text]);
    const two = 'Please leave <browser_instruction>this</browser_instruction> alone';
    const again = await parse([prompt(two), say('ok')]);
    expect(again.exchanges.map((e) => e.userText)).toEqual([two]);
  });

  it('drops a record whose origin says it was not typed, and the reply to it does not join the previous exchange', async () => {
    n = 0;
    const out = await parse([
      prompt('first question', { origin: { kind: 'human' } }),
      say('first answer'),
      prompt('a plain-looking line made up by a scheduler', { origin: { kind: 'task-notification' } }),
      say('reply to the notification'),
    ]);
    expect(out.exchanges.map((e) => [e.userText, e.replyText])).toEqual([['first question', 'first answer']]);
    expect(out.exchangeDrops?.nonHuman).toBe(1);
  });

  it('drops a record whose turn or prompt source is the system', async () => {
    n = 0;
    const out = await parse([
      prompt('typed by a person'),
      say('ok'),
      prompt('made-up system line', { promptSource: 'system' }),
      prompt('made-up peer line', { turnOrigin: 'peer' }),
    ]);
    expect(out.exchanges.map((e) => e.userText)).toEqual(['typed by a person']);
    expect(out.exchangeDrops?.nonHuman).toBe(2);
  });

  it('opens nothing for a session continuation notice', async () => {
    n = 0;
    const out = await parse([
      prompt('Real question here', {}),
      say('ok'),
      prompt('This session is being continued from a previous conversation that ran out of context. Made-up summary.', {
        isVisibleInTranscriptOnly: true,
      }),
      prompt('This session is being continued from a previous conversation. Made-up summary again.'),
    ]);
    expect(out.exchanges.map((e) => e.userText)).toEqual(['Real question here']);
    expect(out.exchangeDrops?.injected).toBe(2);
  });

  it('counts the expanded prompt a command injects, and keeps the command with the arguments typed', async () => {
    n = 0;
    const out = await parse([
      prompt(
        '<command-name>/deploy</command-name>\n<command-message>deploy</command-message>\n<command-args>staging now</command-args>',
      ),
      prompt('Made-up expanded instructions for the deploy command, many lines long.', { isMeta: true }),
      say('Deploying.'),
    ]);
    expect(out.exchanges.map((e) => [e.userText, e.replyText])).toEqual([['/deploy staging now', 'Deploying.']]);
    expect(out.exchangeDrops?.expansion).toBe(1);
  });

  it('keeps a command with no arguments as its name alone', async () => {
    n = 0;
    const { exchanges } = await parse([
      prompt(
        '<command-name>/compact</command-name><command-message>compact</command-message><command-args></command-args>',
      ),
      say('ok'),
    ]);
    expect(exchanges.map((e) => e.userText)).toEqual(['/compact']);
  });

  it('yields zero exchanges for a one-shot session with no assistant activity', async () => {
    n = 0;
    const out = await parse([prompt('Review this change and list the bugs.')]);
    expect(out.exchanges).toEqual([]);
    expect(out.exchangeDrops?.automated).toBe(1);
  });

  it('yields zero exchanges for a one-shot session whose single prompt is a pasted diff, even with a reply', async () => {
    n = 0;
    const diff = [
      'diff --git a/x.ts b/x.ts',
      '--- a/x.ts',
      '+++ b/x.ts',
      '@@ -1,2 +1,2 @@',
      '-const a = 1;',
      '+const a = 2;',
    ].join('\n');
    const out = await parse([prompt(`Review the following diff.\n${diff}`), say('Looks fine.')]);
    expect(out.exchanges).toEqual([]);
    expect(out.exchangeDrops?.automated).toBe(1);
  });

  it('keeps a one-shot session that is a short typed question with a reply', async () => {
    n = 0;
    const { exchanges } = await parse([prompt('Why is the queue in Postgres?'), say('Because of locking.')]);
    expect(exchanges).toHaveLength(1);
  });

  it('keeps one prompt with only tool calls: the session did work', async () => {
    n = 0;
    const { exchanges } = await parse([prompt('run it'), use('t1', 'Bash', { command: 'ls' })]);
    expect(exchanges).toHaveLength(1);
  });

  it('gives counts of zero for an ordinary session', async () => {
    n = 0;
    const out = await parse([prompt('hello there'), say('hi'), prompt('and again'), say('ok')]);
    expect(out.exchangeDrops).toEqual({ injected: 0, nonHuman: 0, expansion: 0, automated: 0 });
  });
});

describe('pasted bulk', () => {
  const diffLines = (count: number): string[] => {
    const out = ['diff --git a/src/q.ts b/src/q.ts', '--- a/src/q.ts', '+++ b/src/q.ts'];
    for (let i = 0; i < count; i++)
      out.push(`@@ -${i},2 +${i},2 @@`, `-  const value${i} = oldCall(${i});`, `+  const value${i} = newCall(${i});`);
    return out;
  };

  it('flags a prompt that is mostly a pasted diff and keeps the typed line first', async () => {
    n = 0;
    const text = `Why did this change drop the retry because it is slow?\n${diffLines(60).join('\n')}`;
    const { exchanges } = await parse([prompt(text), say('It was slow.'), prompt('thanks'), say('ok')]);
    const e = exchanges[0];
    expect(e.flags).toContain('pasted');
    expect(e.userText.startsWith('Why did this change drop the retry because it is slow?')).toBe(true);
    expect(e.userText).toContain(PASTE_MARK);
    expect(exchanges[1].flags).not.toContain('pasted');
  });

  it('stores the typed lines and at most 1,500 characters of the paste, cutting after redaction', async () => {
    n = 0;
    const secret = ['gh', 'p_', 'Zq8Wk3Lp9XvT2mNb5RyH7dFc1AeJ4uGs0123'].join('');
    const lines = diffLines(80);
    // The secret starts a little before the 1,500th character of the paste.
    let at = 0;
    let k = 0;
    while (at < 1480) at += lines[k++].length + 1;
    lines.splice(k, 0, `+  const token = '${secret}';`);
    const text = `Please explain why this is needed.\n${lines.join('\n')}`;
    const base = tempDir('exch-paste-');
    const project = join(base, 'proj');
    const claude = join(base, 'claude');
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, 'a.ts'), 'export const a = 1;\n');
    const sessions = join(claude, 'projects', encodeProjectPath(project));
    mkdirSync(sessions, { recursive: true });
    const body = [prompt(text), say('ok'), prompt('next'), say('fine')].map((l) =>
      JSON.stringify({ ...JSON.parse(l), cwd: project }),
    );
    writeFileSync(join(sessions, 'sess-1.jsonl'), body.join('\n'));
    const cov = await syncProject({
      git: fakeGit(),
      projectDir: project,
      dbPath: join(base, 'i.db'),
      claudeDir: claude,
    });
    const s = new Store(join(base, 'i.db'));
    const rows = s.history.exchangesOf('sess-1');
    s.close();
    const e = rows[0];
    expect(e.flags).toContain('pasted');
    expect(e.userText).toContain('Please explain why this is needed.');
    expect(e.userText).not.toContain(secret);
    expect(e.userText).not.toContain(secret.slice(0, 10));
    const paste = e.userText.slice(e.userText.indexOf(PASTE_MARK) + PASTE_MARK.length);
    expect(paste.length).toBeLessThanOrEqual(1501);
    expect(paste.length).toBeGreaterThan(1300);
    expect(cov.exchangeDrops ?? []).toEqual([]);
  });

  it('scores cue words in the typed part only', async () => {
    n = 0;
    const pasted = diffLines(60).map((l) =>
      l.startsWith('+  const') ? `${l} // because instead rather than never always` : l,
    );
    const { exchanges } = await parse([
      prompt(`ok\n${pasted.join('\n')}`),
      say('fine'),
      prompt('We chose this because it is simple'),
      say('ok'),
    ]);
    expect(exchanges[0].flags).toContain('pasted');
    expect(exchangeSignal(exchanges[0])).toBe(0);
    expect(exchangeSignal(exchanges[1])).toBe(4);
    expect(exchangeSignal({ userText: `ok\n\n${PASTE_MARK}\nbecause instead`, replyText: '', flags: ['pasted'] })).toBe(
      0,
    );
    expect(
      exchangeSignal({ userText: `ok because\n\n${PASTE_MARK}\nbecause instead`, replyText: '', flags: ['pasted'] }),
    ).toBe(2);
  });

  it('does not flag a long typed prompt, nor one with a short pasted snippet', async () => {
    n = 0;
    const prose = 'We talked about the queue and how jobs get claimed by workers. '.repeat(60);
    const snippet = `Here is the error I see:\n${['at run (a.ts:1:1)', 'at main (a.ts:2:1)'].join('\n')}\n${prose}`;
    const { exchanges } = await parse([prompt(prose), say('a'), prompt(snippet), say('b')]);
    expect(prose.length).toBeGreaterThan(2000);
    expect(exchanges.map((e) => e.flags)).toEqual([[], []]);
    expect(exchanges[0].userText).toBe(prose.trim());
  });

  it('keeps the typed text before and after a pasted block', async () => {
    n = 0;
    const text = `Look at this first.\n${diffLines(60).join('\n')}\nNow tell me why.`;
    const { exchanges } = await parse([prompt(text), say('ok'), prompt('and'), say('ok')]);
    expect(exchanges[0].userText.startsWith(`Look at this first.\nNow tell me why.\n\n${PASTE_MARK}\n`)).toBe(true);
  });

  it('keeps the typed lines between two pasted blocks as typed, not as paste', async () => {
    n = 0;
    const middle = 'This second part is the one that fails, and I expect it to behave like the first.';
    const text = ['Look at this first.', ...diffLines(40), middle, ...diffLines(40), 'Now tell me why.'].join('\n');
    const { exchanges } = await parse([prompt(text), say('ok'), prompt('and'), say('ok')]);
    const typed = exchanges[0].userText.slice(0, exchanges[0].userText.indexOf(PASTE_MARK));
    expect(typed).toContain('Look at this first.');
    expect(typed).toContain(middle);
    expect(typed).toContain('Now tell me why.');
    const pasted = exchanges[0].userText.slice(exchanges[0].userText.indexOf(PASTE_MARK));
    expect(pasted).not.toContain(middle);
    expect(pasted).toContain('diff --git');
    expect(exchanges[0].flags).toContain('pasted');
  });

  it('keeps a short odd line inside a pasted block as paste', async () => {
    n = 0;
    const text = ['Why is this slow?', ...diffLines(40), 'ok', ...diffLines(40)].join('\n');
    const { exchanges } = await parse([prompt(text), say('ok'), prompt('and'), say('ok')]);
    const typed = exchanges[0].userText.slice(0, exchanges[0].userText.indexOf(PASTE_MARK));
    expect(typed.trim()).toBe('Why is this slow?');
  });
});

describe('drop counts in coverage', () => {
  it('reports counts per session, and nothing for a session that dropped nothing', async () => {
    n = 0;
    const base = tempDir('exch-drops-');
    const project = join(base, 'proj');
    const claude = join(base, 'claude');
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, 'a.ts'), 'export const a = 1;\n');
    const sessions = join(claude, 'projects', encodeProjectPath(project));
    mkdirSync(sessions, { recursive: true });
    const write = (id: string, lines: string[]): void =>
      writeFileSync(
        join(sessions, `${id}.jsonl`),
        lines.map((l) => JSON.stringify({ ...JSON.parse(l), cwd: project })).join('\n'),
      );
    write('noisy', [prompt('<local-command-stdout>x</local-command-stdout>'), prompt('a real question'), say('ok')]);
    write('quiet', [prompt('hello'), say('hi')]);
    write('oneshot', [prompt('Review this please')]);
    const cov = await syncProject({
      git: fakeGit(),
      projectDir: project,
      dbPath: join(base, 'i.db'),
      claudeDir: claude,
    });
    expect(cov.exchangeDrops).toEqual([
      { sessionId: 'noisy', injected: 1, nonHuman: 0, expansion: 0, automated: 0 },
      { sessionId: 'oneshot', injected: 0, nonHuman: 0, expansion: 0, automated: 1 },
    ]);
  });
});
