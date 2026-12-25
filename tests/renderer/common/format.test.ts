import { describe, expect, it } from 'vitest';
import { answerCopyText, durationText, plural } from '../../../src/renderer/common/format';
import { statusLine, type AskStatus } from '../../../src/renderer/common/ask-state';
import { progressText } from '../../../src/renderer/app/home/progress-rows';
import { skipExampleLines, summaryLines } from '../../../src/renderer/app/home/coverage-lines';
import type { CoverageSummary } from '../../../src/shared/types';
import { REINCLUDE_HINT } from '../../../src/shared/skip-labels';

describe('statusLine', () => {
  const cases: Array<[AskStatus, string | null, string | null]> = [
    ['working', null, 'Thinking…'],
    ['done', null, 'Dunnit'],
    ['done', 'the kettle', 'Not found'],
    ['error', null, null],
    ['idle', null, null],
  ];
  it.each(cases)('%s / %s gives %s', (status, notFound, want) => {
    expect(statusLine(status, notFound)).toBe(want);
  });
});

const base: CoverageSummary = {
  codeFiles: 4,
  skipped: [],
  tooLarge: 0,
  commits: 0,
  sessions: 2,
  sessionsKeptFromDeleted: 0,
  subagentRuns: 0,
  memoryNotes: 0,
  oldestSession: '2026-10-01',
  newestSession: '2026-10-02',
  historyAvailable: true,
  sessionsNotUsed: 0,
  problems: [],
  tookMs: 1200,
};

describe('summaryLines', () => {
  it('summarises code, git and history', () => {
    const lines = summaryLines(base);
    expect(lines).toHaveLength(3); // one line each for code, git and history
    expect(lines[0]).toMatch(/\b4\b/);
    expect(lines[2]).toContain('2026-10-01');
    expect(lines[2]).toContain('2026-10-02');
  });
  it('mentions what was skipped, what was too large and what could not be used', () => {
    const input = {
      ...base,
      codeFiles: 1,
      skipped: [
        { reason: 'binary', count: 2 },
        { reason: 'secret-file', count: 1 },
      ],
      tooLarge: 3,
      sessionsNotUsed: 1,
      sessionsKeptFromDeleted: 1,
      subagentRuns: 2,
    };
    const lines = summaryLines(input);
    expect(lines[0]).toContain('2 binary');
    expect(lines[0]).toContain('1 secret-file');
    // Each of these adds one line, and the line carries the count.
    const added = (without: Partial<typeof input>): string[] =>
      lines.filter((l) => !summaryLines({ ...input, ...without }).includes(l));
    expect(added({ tooLarge: 0 }).join('\n')).toMatch(/\b3\b/);
    expect(added({ sessionsNotUsed: 0 })).toHaveLength(1);
    expect(lines.find((l) => l.startsWith('Claude Code and Cursor history'))).toContain('2 subagent runs');
  });
  it('lists up to three example paths per skip reason and how to re-include', () => {
    const lines = summaryLines({
      ...base,
      skipped: [
        {
          reason: 'dependency',
          count: 120,
          examples: ['node_modules/a/index.js', 'node_modules/b/index.js', 'node_modules/c/index.js'],
        },
        { reason: 'minified', count: 2, examples: ['a.min.js', 'b.min.js'] },
        { reason: 'secret-file', count: 1 },
      ],
    });
    const dependency = lines.find((l) => l.includes('node_modules/a/index.js'))!;
    expect(dependency).toContain('120');
    for (const path of ['node_modules/b/index.js', 'node_modules/c/index.js']) expect(dependency).toContain(path);
    const minified = lines.find((l) => l.includes('a.min.js'))!;
    expect(minified).toContain('b.min.js');
    expect(minified).toMatch(/\b2\b/);
    expect(lines.some((l) => l.startsWith('Skipped as secret-file'))).toBe(false);
    expect(lines).toContain(REINCLUDE_HINT);
    expect(lines.join('\n')).not.toContain('Excluded paths');
  });
  it('shows documentation that was skipped with its count and an example', () => {
    const s = { ...base, skipped: [{ reason: 'documentation', count: 3, examples: ['README.md'] }] };
    expect(summaryLines(s)[0]).toMatch(/\b3\b/);
    expect(summaryLines(s).find((l) => l.includes('README.md'))).toMatch(/\b3\b/);
  });
  it('adds no re-include hint when no example is shown', () => {
    const lines = summaryLines({ ...base, skipped: [{ reason: 'secret-file', count: 1 }] });
    expect(lines.some((l) => l.includes('leading !'))).toBe(false);
  });
  it('shows a notice line before the problems, and nothing when there is none', () => {
    const notice = 'History now includes 2 Cursor chats for this folder.';
    const lines = summaryLines({ ...base, notices: [notice], problems: ['A problem.'] });
    expect(lines.indexOf(notice)).toBeGreaterThan(-1);
    expect(lines.indexOf(notice)).toBeLessThan(lines.indexOf('A problem.'));
    expect(summaryLines(base)).toHaveLength(3);
  });
  it('says plainly when no history was found, and lists problems', () => {
    const lines = summaryLines({
      ...base,
      sessions: 0,
      historyAvailable: false,
      oldestSession: undefined,
      newestSession: undefined,
      problems: ['History not updated: unreadable'],
    });
    const history = lines.find((l) => l.startsWith('Claude Code and Cursor history'))!;
    expect(history).toBeDefined();
    expect(history).not.toMatch(/\d{4}-\d\d/); // no dates: nothing was found
    expect(lines).toContain('History not updated: unreadable');
  });
});

describe('answerCopyText', () => {
  const c = String.fromCharCode;
  const [CR, LF, TAB] = [c(13), c(10), c(9)];
  it('turns CRLF and lone CR into LF, keeps tab and newline, and drops other control characters', () => {
    expect(answerCopyText(`a${CR}${LF}b${CR}c${LF}d${TAB}e`)).toBe(`a${LF}b${LF}c${LF}d${TAB}e`);
    expect(answerCopyText(`x${c(0)}y${c(7)}z${c(27)}[0m${c(127)}!`)).toBe('xyz[0m!');
  });
  it('puts the notice of a cut-short answer after the text, and adds nothing otherwise', () => {
    expect(answerCopyText('Half an answer', 'NOTICE')).toBe(`Half an answer${LF}${LF}NOTICE`);
    expect(answerCopyText('Whole answer', undefined)).toBe('Whole answer');
  });
  it('leaves ordinary text, non-ASCII text and an empty string alone', () => {
    expect(answerCopyText('Café 日本語')).toBe('Café 日本語');
    expect(answerCopyText('')).toBe('');
  });
  it('produces text the strict copy schema accepts', async () => {
    const { INVOKE_ARGS, IPC } = await import('../../../src/shared/ipc-contract');
    expect(INVOKE_ARGS[IPC.answerCopy].safeParse([answerCopyText(`a${CR}${LF}b${c(0)}${c(11)}`)]).success).toBe(true);
  });
});

describe('progressText', () => {
  it('names the phase and counts files', () => {
    expect(progressText(null)).toBe('');
    const counted = progressText({ projectId: 'a', phase: 'code', done: 12, total: 40 });
    expect(counted).toContain('12');
    expect(counted).toContain('40');
    expect(progressText({ projectId: 'a', phase: 'code' })).not.toMatch(/\d/);
    const phases = (['code', 'git', 'history', 'memory'] as const).map((phase) =>
      progressText({ projectId: 'a', phase }),
    );
    expect(progressText({ projectId: 'a', phase: 'history' })).toContain('Cursor');
    expect(new Set(phases).size).toBe(4); // each phase has its own text
    for (const text of phases) expect(text).not.toBe('');
  });
});

describe('references', () => {
  it('pluralises', () => {
    expect([plural(0, 'file'), plural(1, 'file'), plural(2, 'file'), plural(2, 'memory note')]).toEqual([
      '0 files',
      '1 file',
      '2 files',
      '2 memory notes',
    ]);
  });
});

describe('durationText', () => {
  it('gives seconds, then minutes and seconds, and never below zero', () => {
    expect([
      durationText(36_000),
      durationText(70_000),
      durationText(125_000),
      durationText(59_600),
      durationText(-5),
    ]).toEqual(['36 s', '1 min 10 s', '2 min 5 s', '1 min 0 s', 'under 1 s']);
    expect([durationText(0), durationText(400), durationText(999), durationText(1000), durationText(1499)]).toEqual([
      'under 1 s',
      'under 1 s',
      'under 1 s',
      '1 s',
      '1 s',
    ]);
  });
});

describe('summaryLines when tracked files are missing', () => {
  it('shows the missing files as a problem line and does not offer to re-include them', () => {
    const lines = summaryLines({
      ...base,
      skipped: [{ reason: 'missing-on-disk', count: 3, examples: ['a.ts'] }],
      problems: ['3 files that git tracks are not in the folder, so they were not read.'],
    });
    expect(lines[0]).toContain('3 not on disk');
    expect(lines).toContain('3 files that git tracks are not in the folder, so they were not read.');
    expect(lines.some((l) => l.startsWith('Skipped as'))).toBe(false);
    expect(lines.join('\n')).not.toContain('linguist');
  });
});

describe('skipExampleLines', () => {
  it('tells how to include a file only when a skipped one can be brought back that way', () => {
    const none = skipExampleLines([{ reason: 'documentation', count: 3, examples: ['README.md'] }]);
    expect(none.join()).toContain('README.md');
    expect(none).not.toContain(REINCLUDE_HINT);
    const some = skipExampleLines([{ reason: 'lockfile', count: 1, examples: ['package-lock.json'] }]);
    expect(some).toContain(REINCLUDE_HINT);
  });
  it('writes no line for a reason whose example list is empty', () => {
    expect(skipExampleLines([{ reason: 'binary', count: 2, examples: [] }])).toEqual([]);
  });
});
