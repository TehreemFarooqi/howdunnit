import { describe, it, expect } from 'vitest';
import { coverageSummary, formatCoverage, formatExtraction } from '../../../../src/main/brain/index/coverage';
import type { Coverage } from '../../../../src/main/brain/types';

const base: Coverage = {
  projectDir: 'C:\\work\\example',
  sessions: { included: 0, keptFromDeleted: 0, subagentRuns: 0 },
  excludedSessions: [],
  suggestedPreviousLocations: [],
  memoryFiles: 0,
  repo: { files: 12, skipped: { 'secret-file': 1 } },
  commits: 30,
  unknownRecordTypes: {},
  malformedLines: 0,
  historyAvailable: false,
  tookMs: 1234,
};

describe('skip examples', () => {
  const repo = {
    files: 1,
    skipped: { dependency: 4, 'secret-file': 1 },
    skippedExamples: { dependency: ['a/x.js', 'b/x.js', 'c/x.js'] },
  };
  it('reach the summary for the window, only for reasons that have them', () => {
    expect(coverageSummary({ ...base, repo }).skipped).toEqual([
      { reason: 'dependency', count: 4, examples: ['a/x.js', 'b/x.js', 'c/x.js'] },
      { reason: 'secret-file', count: 1 },
    ]);
  });
  it('show in the CLI text with the re-include hint', () => {
    const out = formatCoverage({ ...base, repo });
    const line = out.split('\n').find((l) => l.includes('a/x.js'))!;
    expect(line).toMatch(/\b4\b/);
    for (const path of ['b/x.js', 'c/x.js']) expect(line).toContain(path);
    expect(out).toContain('-linguist-vendored'); // the attributes that bring a skipped file back
    expect(out).toContain("--exclude '!glob'");
    expect(out).not.toContain('Excluded paths');
  });
  it('lists documentation as skipped with its count and keeps the internal key', () => {
    const doc = { files: 1, skipped: { documentation: 2 }, skippedExamples: { documentation: ['README.md'] } };
    const out = formatCoverage({ ...base, repo: doc });
    expect(out.split('\n').find((l) => l.includes('README.md'))).toMatch(/\b2\b/);
    expect(coverageSummary({ ...base, repo: doc }).skipped[0].reason).toBe('documentation');
  });
});

describe('a Cursor notice names the computer it is kept on', () => {
  it('says this Mac when the process is darwin', () => {
    const saved = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' });
    try {
      const coverage = { ...base, cursorNotice: 2 };
      expect(formatCoverage(coverage)).toMatch(/this Mac/);
      expect(formatCoverage(coverage)).not.toMatch(/this PC/);
      expect(coverageSummary(coverage).notices?.join('\n')).toMatch(/this Mac/);
    } finally {
      if (saved) Object.defineProperty(process, 'platform', saved);
    }
  });
});

describe('formatCoverage', () => {
  it('says when no history was found, points at --previous, and counts the files with what was skipped', () => {
    const out = formatCoverage(base);
    const history = out.split('\n').find((l) => l.includes('history:'))!;
    expect(history).not.toMatch(/\d{4}-\d\d/);
    expect(out).toContain('--previous');
    expect(out).toContain('12 files');
    expect(out).toContain('1 secret-file');
  });

  it('names the files not indexed because of their size, five at most', () => {
    const tooLarge = ['a.json', 'b.ipynb', 'c.csv', 'd.log', 'e.json', 'f.json', 'g.json'];
    const out = formatCoverage({ ...base, repo: { files: 12, skipped: { 'too-large': 7 }, tooLarge } });
    const line = out.split('\n').find((l) => l.includes('a.json'))!;
    for (const name of tooLarge.slice(0, 5)) expect(line).toContain(name);
    for (const name of tooLarge.slice(5)) expect(line).not.toContain(name);
    expect(line).toContain('+2');
    const one = formatCoverage({ ...base, repo: { files: 12, skipped: { 'too-large': 1 }, tooLarge: ['a.json'] } });
    expect(one.split('\n').find((l) => l.includes('a.json'))).not.toMatch(/\+\d/);
  });

  it('names a separate repository inside the folder and how to use its history', () => {
    const out = formatCoverage({
      ...base,
      historyAvailable: true,
      sessions: { included: 1, keptFromDeleted: 0, subagentRuns: 0 },
      excludedSessions: [
        { file: 's2.jsonl', sessionId: 's2', reason: 'nested-repo', outsidePaths: ['C:\\work\\example\\vendor\\lib'] },
      ],
    });
    expect(out.split('\n').find((l) => l.includes('C:\\work\\example\\vendor\\lib'))).toBeDefined();
    expect(
      formatCoverage({
        ...base,
        historyAvailable: true,
        sessions: { included: 1, keptFromDeleted: 0, subagentRuns: 0 },
      }),
    ).not.toContain('vendor');
  });

  it('says when the code could not be read instead of reporting zero files', () => {
    const out = formatCoverage({
      ...base,
      repo: { files: 0, skipped: {}, problem: 'git could not read this repo (fatal: detected dubious ownership)' },
    });
    expect(out).toContain('fatal: detected dubious ownership'); // the reason git gave is shown
    expect(out).not.toMatch(/\b0 files\b/);
  });

  it('says when git history goes back further than the session history', () => {
    const out = formatCoverage({
      ...base,
      historyAvailable: true,
      oldestCommit: '2026-03-01T09:00:00.000Z',
      sessions: {
        included: 2,
        keptFromDeleted: 0,
        subagentRuns: 0,
        oldest: '2026-09-14T08:00:00.000Z',
        newest: '2026-10-29T17:00:00.000Z',
      },
    });
    const line = out.split('\n').find((l) => l.includes('2026-03-01'))!;
    expect(line).toContain('2026-09-14');
  });

  it('reports sessions, their date range and history kept from earlier runs without claiming who deleted it', () => {
    const out = formatCoverage({
      ...base,
      historyAvailable: true,
      memoryFiles: 3,
      sessions: {
        included: 12,
        keptFromDeleted: 2,
        subagentRuns: 1,
        oldest: '2026-09-14T08:00:00.000Z',
        newest: '2026-10-29T17:00:00.000Z',
      },
    });
    const line = out.split('\n').find((l) => l.includes('2026-09-14'))!;
    for (const part of ['12', '2026-10-29', '2 no longer on disk', '1 subagent run', '3 memory notes'])
      expect(line).toContain(part);
    expect(line).not.toMatch(/deleted by/i); // it does not say who removed the sessions
  });

  it('separates "found but not used" from "none found", and counts why sessions were left out', () => {
    const out = formatCoverage({
      ...base,
      excludedSessions: [
        { file: 'a', sessionId: 'a', reason: 'outside-folder', outsidePaths: ['C:\\other'] },
        { file: 'b', sessionId: 'b', reason: 'no-cwd', outsidePaths: [] },
      ],
    });
    const history = out.split('\n').find((l) => l.includes('history:'))!;
    expect(history).toMatch(/\b2\b/);
    expect(history).not.toBe(
      formatCoverage(base)
        .split('\n')
        .find((l) => l.includes('history:')),
    );
    const notUsed = out.split('\n').find((l) => l.includes('Not used'))!;
    expect(notUsed).toMatch(/\b2\b.*\b1\b.*\b1\b/);
  });

  it('reports a history folder that could not be read and a shared history folder', () => {
    const out = formatCoverage({
      ...base,
      historyProblem: 'could not read C:\\x\\projects (EPERM)',
      sharedHistoryWith: ['C:\\work\\example_app'],
    });
    expect(out).toContain('C:\\x\\projects (EPERM)');
    expect(out).toContain('C:\\work\\example_app');
  });

  it('points at a likely previous location without using it', () => {
    const out = formatCoverage({
      ...base,
      historyAvailable: true,
      sessions: { ...base.sessions, included: 1 },
      excludedSessions: [{ file: 'f', sessionId: 's', reason: 'outside-folder', outsidePaths: ['C:\\old\\example'] }],
      suggestedPreviousLocations: ['C:\\old\\example'],
    });
    expect(out.split('\n').find((l) => l.includes('Not used'))).toMatch(/\b1\b/);
    expect(out).toContain('--previous "C:\\old\\example"');
  });
});

describe('coverageSummary history problems', () => {
  it('chooses the history sentence from the source id, not from the problem text', () => {
    const cursor = coverageSummary({
      ...base,
      historyProblem: 'could not read history (EACCES)',
      historyProblemSource: 'cursor',
    });
    const claude = coverageSummary({
      ...base,
      historyProblem: 'could not read C:\\other (EACCES)',
      historyProblemSource: 'claude-code',
    });
    expect(cursor.problems).toHaveLength(1);
    expect(claude.problems).toHaveLength(1);
    expect(cursor.problems[0]).not.toBe(claude.problems[0]);
    expect(claude.problems[0]).not.toContain('C:\\other');
  });

  it('replaces a Cursor history problem with a fixed summary sentence and drops raw details', () => {
    const s = coverageSummary({
      ...base,
      historyProblem: 'could not read C:\\Users\\someone\\AppData\\Roaming\\Cursor\\User (unreadable)',
      historyProblemSource: 'cursor',
    });
    expect(s.problems).toHaveLength(1);
    expect(s.problems[0]).not.toContain('C:\\Users');
    expect(s.problems[0]).not.toContain('AppData');
    expect(s.problems[0]).not.toContain('unreadable');
  });
});

describe('formatExtraction', () => {
  it('counts files by method, most first', () => {
    const out = formatExtraction({ 'tree-sitter': 41, regex: 3 }, []);
    expect(out).toMatch(/41\D+tree-sitter/);
    expect(out.indexOf('41')).toBeLessThan(out.indexOf('3', out.indexOf('41') + 2));
  });
  it('says which parsers could not load', () => {
    expect(formatExtraction({ regex: 5 }, ['go'])).toContain('go');
    expect(formatExtraction({ regex: 5 }, [])).not.toContain('go');
    expect(formatExtraction({}, [])).not.toMatch(/\d/);
  });
});

describe('tracked files missing from the folder', () => {
  const repo = {
    files: 8,
    skipped: { 'missing-on-disk': 4 },
    skippedExamples: { 'missing-on-disk': ['a/x.ts', 'b/y.ts', 'c/z.ts'] },
  };
  it('say in the summary how many are missing, so coverage is not shown as complete', () => {
    const s = coverageSummary({ ...base, repo });
    expect(s.problems).toHaveLength(1);
    expect(s.problems[0]).toMatch(/\b4\b/);
    expect(s.filesNotOnDisk).toBe(4);
    const one = coverageSummary({ ...base, repo: { files: 8, skipped: { 'missing-on-disk': 1 } } });
    expect(one.problems).toHaveLength(1);
    expect(one.problems[0]).toMatch(/\b1\b/);
    expect(one.problems[0]).not.toBe(s.problems[0]);
    expect(s.skipped).toEqual([{ reason: 'missing-on-disk', count: 4, examples: ['a/x.ts', 'b/y.ts', 'c/z.ts'] }]);
  });
  it('say it in the CLI text, without the hint for re-including a file, which cannot bring a missing file back', () => {
    const out = formatCoverage({ ...base, repo });
    expect(out.split('\n').find((l) => /not on disk/i.test(l) && l.includes('4'))).toBeDefined();
    expect(out).toContain('4 not on disk');
    expect(out).not.toContain('linguist');
  });
  it('say nothing when none is missing', () => {
    expect(coverageSummary(base).problems).toEqual([]);
    expect(formatCoverage(base)).not.toContain('Not on disk');
  });
});

describe('files git tracks that are not in the folder: only what is known is said', () => {
  it('says that they are not in the folder and were not read, with no reason, and marks the coverage incomplete', () => {
    const s = coverageSummary({ ...base, repo: { files: 8, skipped: { 'missing-on-disk': 2 } } });
    expect(s.problems).toHaveLength(1);
    expect(s.problems[0]).toMatch(/\b2\b/);
    expect(s.filesNotOnDisk).toBe(2);
    expect(s.problems.join(' ')).not.toMatch(/sparse|partial|deleted|in full/); // no reason is guessed
    expect(coverageSummary({ ...base, repo: { files: 8, skipped: { 'missing-on-disk': 1 } } }).filesNotOnDisk).toBe(1);
    expect(coverageSummary(base).filesNotOnDisk).toBe(0);
  });
});

describe('coverageSummary for a git folder that is not the project’s own', () => {
  it('says which command mends a moved folder', () => {
    const repo = { files: 0, skipped: {}, problem: 'x', problemReason: 'not-own' as const };
    expect(coverageSummary({ ...base, repo }).problems?.join('\n')).toContain('git worktree repair');
  });
});
