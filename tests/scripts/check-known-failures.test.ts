import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkKnownFailures } from '../../scripts/check-known-failures.mjs';
import { fromRoot } from '../helpers/paths';
import { tempDir } from '../helpers/temp';

/** A Vitest JSON report matching Vitest's real reporter shape, where `numFailedTestSuites` counts files plus every failed `describe` block. */
function vitestReport(
  files: {
    file: string;
    cases: { title: string; status: string; suite?: string; suites?: string[] }[];
    status?: string;
    message?: string;
  }[],
) {
  const testResults = files.map((file) => ({
    name: file.file,
    status: file.status ?? (file.cases.some((test) => test.status === 'failed') ? 'failed' : 'passed'),
    message: file.message ?? '',
    assertionResults: file.cases.map((test) => {
      const ancestors = test.suites ?? (test.suite ? [test.suite] : []);
      return {
        ancestorTitles: ancestors,
        title: test.title,
        fullName: ancestors.length ? `${ancestors.join(' ')} ${test.title}` : test.title,
        status: test.status,
      };
    }),
  }));
  let numTotalTestSuites = 0;
  let numFailedTestSuites = 0;
  let numPassedTestSuites = 0;
  let numTotalTests = 0;
  let numFailedTests = 0;
  let numPassedTests = 0;
  let numPendingTests = 0;
  for (const file of testResults) {
    numTotalTestSuites += 1;
    if (file.status === 'failed') numFailedTestSuites += 1;
    else numPassedTestSuites += 1;
    const suiteStatus = new Map<string, 'passed' | 'failed'>();
    for (const assertion of file.assertionResults) {
      numTotalTests += 1;
      if (assertion.status === 'failed') numFailedTests += 1;
      else if (assertion.status === 'passed') numPassedTests += 1;
      else numPendingTests += 1;
      for (let depth = 1; depth <= assertion.ancestorTitles.length; depth++) {
        const key = assertion.ancestorTitles.slice(0, depth).join('\0');
        const prev = suiteStatus.get(key);
        suiteStatus.set(key, prev === 'failed' || assertion.status === 'failed' ? 'failed' : 'passed');
      }
    }
    for (const status of suiteStatus.values()) {
      numTotalTestSuites += 1;
      if (status === 'failed') numFailedTestSuites += 1;
      else numPassedTestSuites += 1;
    }
  }
  return {
    numTotalTestSuites,
    numPassedTestSuites,
    numFailedTestSuites,
    numPendingTestSuites: 0,
    numTotalTests,
    numPassedTests,
    numFailedTests,
    numPendingTests,
    numTodoTests: 0,
    success: numFailedTestSuites === 0 && numFailedTests === 0,
    testResults,
  };
}

function known(tests: { file: string; name: string; issue: string; allowPass?: boolean }[]) {
  return { tests };
}

/** Writes a report and a list into a temp folder and runs the check. Strings are written as-is.
 *  `vitestExit` is the process status from `vitest run`, when the caller captured one. */
function check(report: unknown, list: unknown, vitestExit?: number) {
  const dir = tempDir('known-failures-');
  const reportPath = join(dir, 'report.json');
  const listPath = join(dir, 'list.json');
  writeFileSync(reportPath, typeof report === 'string' ? report : JSON.stringify(report));
  writeFileSync(listPath, typeof list === 'string' ? list : JSON.stringify(list));
  return checkKnownFailures(reportPath, listPath, vitestExit);
}

const alpha = '/repo/tests/main/alpha.test.ts';
const alphaRel = 'tests/main/alpha.test.ts';
const beta = '/repo/tests/main/beta.test.ts';
const betaRel = 'tests/main/beta.test.ts';

describe('checkKnownFailures', () => {
  it('fails when a test fails and is not on the list, and names that test', () => {
    const result = check(
      vitestReport([
        { file: alpha, cases: [{ suite: 'alpha', title: 'fails closed', status: 'failed' }] },
        {
          file: beta,
          cases: [{ suite: 'beta', title: 'stays listed', status: 'failed' }],
        },
      ]),
      known([{ file: betaRel, name: 'beta stays listed', issue: '#46' }]),
    );
    expect(result.ok).toBe(false);
    const problems = result.problems.join('\n');
    expect(problems).toContain('fails closed');
    expect(problems).toContain(alphaRel);
    expect(problems).not.toContain('stays listed');
  });

  it('passes when every failure is listed, and records those failures with their issue', () => {
    const result = check(
      vitestReport([
        { file: alpha, cases: [{ suite: 'alpha', title: 'fails closed', status: 'failed' }] },
        { file: beta, cases: [{ suite: 'beta', title: 'passes', status: 'passed' }] },
      ]),
      known([{ file: alphaRel, name: 'alpha fails closed', issue: '#46' }]),
    );
    expect(result.ok).toBe(true);
    expect(result.problems).toEqual([]);
    const allowed = result.allowed.join('\n');
    expect(allowed).toContain('fails closed');
    expect(allowed).toContain('#46');
    expect(allowed).not.toContain('passes');
  });

  it('fails when a listed test passed, and names the entry to remove', () => {
    const result = check(
      vitestReport([{ file: alpha, cases: [{ suite: 'alpha', title: 'fails closed', status: 'passed' }] }]),
      known([{ file: alphaRel, name: 'alpha fails closed', issue: '#46' }]),
    );
    expect(result.ok).toBe(false);
    const problems = result.problems.join('\n');
    expect(problems).toContain('alpha fails closed');
    expect(problems).toMatch(/remove/i);
    expect(problems).toMatch(/list/i);
  });

  it('fails when a listed test was skipped or is absent', () => {
    const skipped = check(
      vitestReport([{ file: alpha, cases: [{ suite: 'alpha', title: 'fails closed', status: 'skipped' }] }]),
      known([{ file: alphaRel, name: 'alpha fails closed', issue: '#46' }]),
    );
    expect(skipped.ok).toBe(false);
    expect(skipped.problems.join('\n')).toContain('alpha fails closed');

    const absent = check(
      vitestReport([{ file: beta, cases: [{ title: 'passes', status: 'passed' }] }]),
      known([{ file: alphaRel, name: 'alpha fails closed', issue: '#46' }]),
    );
    expect(absent.ok).toBe(false);
    expect(absent.problems.join('\n')).toContain('alpha fails closed');
  });

  it('allows a flaky listed test to pass or fail, and still fails when that test is absent', () => {
    const entry = { file: alphaRel, name: 'embedder drifts', issue: '#48', allowPass: true };
    const failed = check(
      vitestReport([{ file: alpha, cases: [{ suite: 'embedder', title: 'drifts', status: 'failed' }] }]),
      known([entry]),
    );
    expect(failed.ok).toBe(true);
    expect(failed.allowed.join('\n')).toContain('embedder drifts');

    const passed = check(
      vitestReport([{ file: alpha, cases: [{ suite: 'embedder', title: 'drifts', status: 'passed' }] }]),
      known([entry]),
    );
    expect(passed.ok).toBe(true);
    expect(passed.problems).toEqual([]);
    expect(passed.allowed.join('\n')).not.toContain('embedder drifts');

    const absent = check(
      vitestReport([{ file: beta, cases: [{ title: 'passes', status: 'passed' }] }]),
      known([entry]),
    );
    expect(absent.ok).toBe(false);
    expect(absent.problems.join('\n')).toContain('embedder drifts');
  });

  it('matches a report path with backslashes to the listed relative file', () => {
    const result = check(
      vitestReport([
        {
          file: 'D:\\repo\\tests\\main\\alpha.test.ts',
          cases: [{ suite: 'alpha', title: 'fails closed', status: 'failed' }],
        },
      ]),
      known([{ file: alphaRel, name: 'alpha fails closed', issue: '#46' }]),
    );
    expect(result.ok).toBe(true);
    expect(result.allowed.join('\n')).toContain('#46');
  });

  it('treats a failed file with no tests as a new failure', () => {
    const result = check(
      vitestReport([{ file: alpha, cases: [], status: 'failed', message: 'Cannot find module synthetic' }]),
      known([]),
    );
    expect(result.ok).toBe(false);
    expect(result.problems.join('\n')).toContain('Cannot find module synthetic');
  });

  it('fails on a malformed report, a malformed list, and a missing report', () => {
    const badReport = check('{', known([]));
    expect(badReport.ok).toBe(false);
    expect(badReport.problems.join('\n')).toMatch(/report\.json/);

    const badList = check(vitestReport([]), '{ "tests": [{ "file": "tests/main/alpha.test.ts" }] }');
    expect(badList.ok).toBe(false);
    expect(badList.problems.join('\n')).toMatch(/list\.json/);

    const dir = tempDir('known-failures-missing-');
    const listPath = join(dir, 'list.json');
    writeFileSync(listPath, JSON.stringify(known([])));
    const missing = checkKnownFailures(join(dir, 'no-report.json'), listPath);
    expect(missing.ok).toBe(false);
    expect(missing.problems.join('\n')).toContain('no-report.json');
  });

  it('reads a Playwright report with the same three rules', () => {
    const report = {
      suites: [
        {
          title: 'bar.spec.ts',
          file: 'tests/e2e/bar.spec.ts',
          specs: [],
          suites: [
            {
              title: 'group',
              file: 'tests/e2e/bar.spec.ts',
              specs: [
                {
                  title: 'collapses',
                  ok: false,
                  tests: [{ status: 'unexpected', expectedStatus: 'passed' }],
                },
                {
                  title: 'expands',
                  ok: true,
                  tests: [{ status: 'expected', expectedStatus: 'passed' }],
                },
              ],
            },
          ],
        },
      ],
      errors: [],
    };
    const listed = check(report, known([{ file: 'tests/e2e/bar.spec.ts', name: 'group collapses', issue: '#47' }]));
    expect(listed.ok).toBe(true);
    expect(listed.allowed.join('\n')).toContain('group collapses');

    const passed = check(
      {
        ...report,
        suites: [
          {
            ...report.suites[0],
            suites: [
              {
                title: 'group',
                file: 'tests/e2e/bar.spec.ts',
                specs: [
                  {
                    title: 'collapses',
                    ok: true,
                    tests: [{ status: 'expected', expectedStatus: 'passed' }],
                  },
                ],
              },
            ],
          },
        ],
      },
      known([{ file: 'tests/e2e/bar.spec.ts', name: 'group collapses', issue: '#47' }]),
    );
    expect(passed.ok).toBe(false);
    expect(passed.problems.join('\n')).toMatch(/remove/i);

    const extra = check(report, known([]));
    expect(extra.ok).toBe(false);
    expect(extra.problems.join('\n')).toContain('group collapses');
  });

  it('matches a Playwright report whose file path is only the spec name', () => {
    const report = {
      suites: [
        {
          title: 'bar.spec.ts',
          file: 'bar.spec.ts',
          specs: [],
          suites: [
            {
              title: 'group',
              file: 'bar.spec.ts',
              specs: [
                {
                  title: 'collapses',
                  ok: false,
                  tests: [{ status: 'unexpected', expectedStatus: 'passed' }],
                },
              ],
            },
          ],
        },
      ],
      errors: [],
    };
    const result = check(report, known([{ file: 'tests/e2e/bar.spec.ts', name: 'group collapses', issue: '#47' }]));
    expect(result.ok).toBe(true);
    expect(result.allowed.join('\n')).toContain('group collapses');
  });

  it('fails when the report contains no tests', () => {
    const result = check({ testResults: [] }, known([]), 0);
    expect(result.ok).toBe(false);
    expect(result.problems.join('\n')).toMatch(/no tests/i);
  });

  it('fails when Vitest exits non-zero and the report has no failing test', () => {
    const result = check(
      vitestReport([{ file: alpha, cases: [{ suite: 'alpha', title: 'passes', status: 'passed' }] }]),
      known([]),
      1,
    );
    expect(result.ok).toBe(false);
    expect(result.failed).toBe(0);
    const problems = result.problems.join('\n');
    expect(problems).toMatch(/non-zero/i);
    expect(problems).toMatch(/outside any test/i);
  });

  it('passes when Vitest exits 0 and every test passed', () => {
    const result = check(
      vitestReport([{ file: alpha, cases: [{ suite: 'alpha', title: 'passes', status: 'passed' }] }]),
      known([]),
      0,
    );
    expect(result.ok).toBe(true);
    expect(result.problems.join('\n')).not.toMatch(/outside any test/i);
  });

  it('fails when Vitest exits above 1 even if every failure is listed', () => {
    const result = check(
      vitestReport([{ file: alpha, cases: [{ suite: 'alpha', title: 'fails closed', status: 'failed' }] }]),
      known([{ file: alphaRel, name: 'alpha fails closed', issue: '#46' }]),
      2,
    );
    expect(result.ok).toBe(false);
    expect(result.problems.join('\n')).toMatch(/exit/i);
  });

  it('passes when a listed failure sits inside nested describe blocks and numFailedTestSuites exceeds failed files', () => {
    const report = vitestReport([
      {
        file: alpha,
        cases: [
          { suites: ['outer', 'inner'], title: 'fails closed', status: 'failed' },
          { suites: ['outer', 'inner'], title: 'still passes', status: 'passed' },
        ],
      },
    ]);
    expect(report.numFailedTestSuites).toBe(3); // 1 file + 2 nested describe blocks
    const result = check(report, known([{ file: alphaRel, name: 'outer inner fails closed', issue: '#46' }]), 1);
    expect(result.ok).toBe(true);
    expect(result.problems).toEqual([]);
    expect(result.allowed).toEqual([`${alphaRel} outer inner fails closed (#46)`]);
  });

  it('passes when Vitest exits non-zero and every failure is listed', () => {
    const result = check(
      vitestReport([{ file: alpha, cases: [{ suite: 'alpha', title: 'fails closed', status: 'failed' }] }]),
      known([{ file: alphaRel, name: 'alpha fails closed', issue: '#46' }]),
      1,
    );
    expect(result.ok).toBe(true);
    expect(result.allowed.join('\n')).toContain('alpha fails closed');
    expect(result.problems.join('\n')).not.toMatch(/outside any test/i);
  });

  it('does not count a todo test as a failure', () => {
    const result = check(
      vitestReport([{ file: alpha, cases: [{ suite: 'alpha', title: 'later', status: 'todo' }] }]),
      known([]),
      0,
    );
    expect(result.ok).toBe(true);
    expect(result.failed).toBe(0);
    expect(result.problems).toEqual([]);
  });

  it('fails when an allowPass entry is skipped, and says it did not run', () => {
    const result = check(
      vitestReport([{ file: alpha, cases: [{ suite: 'embedder', title: 'drifts', status: 'skipped' }] }]),
      known([{ file: alphaRel, name: 'embedder drifts', issue: '#48', allowPass: true }]),
    );
    expect(result.ok).toBe(false);
    expect(result.problems.join('\n')).toMatch(/did not run/);
    expect(result.problems.join('\n')).toContain('embedder drifts');
  });

  it('fails when a Playwright report carries a run error and no test failed', () => {
    const result = check({ suites: [], errors: [{ message: 'browser missing' }] }, known([]));
    expect(result.ok).toBe(false);
    expect(result.problems.join('\n')).toContain('browser missing');
  });
});

describe('check-known-failures command line', () => {
  const script = fromRoot('scripts/check-known-failures.mjs');

  const run = (args: string[]): { status: number; out: string } => {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    return { status: result.status ?? 1, out: `${result.stdout ?? ''}${result.stderr ?? ''}` };
  };

  const files = (report: unknown, list: unknown): { reportPath: string; listPath: string } => {
    const dir = tempDir('known-failures-cli-');
    const reportPath = join(dir, 'report.json');
    const listPath = join(dir, 'list.json');
    writeFileSync(reportPath, JSON.stringify(report));
    writeFileSync(listPath, JSON.stringify(list));
    return { reportPath, listPath };
  };

  it('exits 0 and prints the allowed failure when only listed tests fail', () => {
    const { reportPath, listPath } = files(
      vitestReport([{ file: alpha, cases: [{ suite: 'alpha', title: 'fails closed', status: 'failed' }] }]),
      known([{ file: alphaRel, name: 'alpha fails closed', issue: '#46' }]),
    );
    const result = run(['--report', reportPath, '--list', listPath]);
    expect(result.status).toBe(0);
    expect(result.out).toContain('alpha fails closed');
    expect(result.out).toContain('#46');
  });

  it('exits non-zero and names the entry to remove when a listed test passed', () => {
    const { reportPath, listPath } = files(
      vitestReport([{ file: alpha, cases: [{ suite: 'alpha', title: 'fails closed', status: 'passed' }] }]),
      known([{ file: alphaRel, name: 'alpha fails closed', issue: '#46' }]),
    );
    const result = run(['--report', reportPath, '--list', listPath]);
    expect(result.status).not.toBe(0);
    expect(result.out).toContain('alpha fails closed');
    expect(result.out).toMatch(/remove/i);
  });

  it('exits non-zero for a missing report, a missing flag and an unknown flag', () => {
    const { listPath } = files(vitestReport([]), known([]));
    const missing = run(['--report', join(listPath, '..', 'no-report.json'), '--list', listPath]);
    expect(missing.status).not.toBe(0);
    expect(missing.out).toContain('no-report.json');

    const flags = run(['--list', listPath]);
    expect(flags.status).not.toBe(0);
    expect(flags.out).toContain('--report');

    const unknown = run(['--report', listPath, '--list', listPath, '--continue']);
    expect(unknown.status).not.toBe(0);
    expect(unknown.out).toContain('--continue');
  });

  it('exits non-zero for --vitest-exit 1 when the report has no failed test', () => {
    const { reportPath, listPath } = files(
      vitestReport([{ file: alpha, cases: [{ title: 'passes', status: 'passed' }] }]),
      known([]),
    );
    const result = run(['--report', reportPath, '--list', listPath, '--vitest-exit', '1']);
    expect(result.status).not.toBe(0);
    expect(result.out).toMatch(/outside any test/i);
  });

  it('exits 0 for --vitest-exit 0 when the report has no failure', () => {
    const { reportPath, listPath } = files(
      vitestReport([{ file: alpha, cases: [{ title: 'passes', status: 'passed' }] }]),
      known([]),
    );
    const result = run(['--report', reportPath, '--list', listPath, '--vitest-exit', '0']);
    expect(result.status).toBe(0);
    expect(result.out).not.toMatch(/outside any test/i);
  });

  it('exits non-zero when --vitest-exit is missing its value or is not a whole number', () => {
    const { reportPath, listPath } = files(vitestReport([]), known([]));
    const missing = run(['--report', reportPath, '--list', listPath, '--vitest-exit']);
    expect(missing.status).not.toBe(0);
    expect(missing.out).toMatch(/--vitest-exit needs an exit code/);

    const bad = run(['--report', reportPath, '--list', listPath, '--vitest-exit', 'nope']);
    expect(bad.status).not.toBe(0);
    expect(bad.out).toContain('nope');
    expect(bad.out).not.toMatch(/Unknown flag/);
  });
});
