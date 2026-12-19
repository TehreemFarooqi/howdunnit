// Compares a Vitest or Playwright JSON report with a known-failures list.
// Usage: node scripts/check-known-failures.mjs --report <report.json> --list <list.json>
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ENTRY_FIELDS = new Set(['file', 'name', 'issue', 'allowPass']);

/** Reads JSON, or a problem naming the path when the file is missing or not JSON. */
function readJson(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { error: `could not read ${file}: ${detail}` };
  }
  try {
    return { value: JSON.parse(text) };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { error: `could not parse ${file}: ${detail}` };
  }
}

function normalize(file) {
  return String(file).replaceAll('\\', '/').replace(/^\.\//, '');
}

/** A reporter path matches a listed path when they are equal, or one is a suffix of the other.
 *  Vitest writes an absolute path; Playwright writes a path relative to its test directory. */
function filesMatch(reportFile, listFile) {
  const report = normalize(reportFile);
  const list = normalize(listFile);
  if (report === '' || list === '') return false;
  return report === list || report.endsWith(`/${list}`) || list.endsWith(`/${report}`);
}

/** Vitest statuses and Playwright outcomes, in one vocabulary. */
function kind(status) {
  if (status === 'passed' || status === 'expected') return 'passed';
  if (status === 'failed' || status === 'unexpected' || status === 'flaky') return 'failed';
  if (status === 'skipped' || status === 'pending' || status === 'todo') return 'skipped';
  return 'unknown';
}

function parseList(value, listPath) {
  const problems = [];
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.tests)) {
    return { problems: [`${listPath}: expected an object with a tests array`], entries: [] };
  }
  for (const key of Object.keys(value)) {
    if (key !== 'tests') problems.push(`${listPath}: unknown field ${key}`);
  }
  const entries = [];
  const seen = new Set();
  for (let index = 0; index < value.tests.length; index++) {
    const entry = value.tests[index];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      problems.push(`${listPath}: entry ${index} is not an object`);
      continue;
    }
    for (const key of Object.keys(entry)) {
      if (!ENTRY_FIELDS.has(key)) problems.push(`${listPath}: entry ${index} has unknown field ${key}`);
    }
    const { file, name, issue } = entry;
    if (typeof file !== 'string' || file === '') problems.push(`${listPath}: entry ${index} is missing file`);
    if (typeof name !== 'string' || name === '') problems.push(`${listPath}: entry ${index} is missing name`);
    if (typeof issue !== 'string' || issue === '') problems.push(`${listPath}: entry ${index} is missing issue`);
    if (entry.allowPass !== undefined && typeof entry.allowPass !== 'boolean') {
      problems.push(`${listPath}: entry ${index} allowPass must be a boolean`);
    }
    if (typeof file !== 'string' || file === '' || typeof name !== 'string' || name === '') continue;
    const id = `${normalize(file)}\n${name}`;
    if (seen.has(id)) problems.push(`${listPath}: duplicate entry ${file} ${name}`);
    seen.add(id);
    if (typeof issue === 'string' && issue !== '') {
      entries.push({ file, name, issue, allowPass: entry.allowPass === true });
    }
  }
  return { problems, entries };
}

function collectVitest(report, reportPath, problems) {
  const found = [];
  for (const file of report.testResults) {
    if (!file || typeof file !== 'object' || typeof file.name !== 'string') {
      problems.push(`${reportPath}: a test file result is missing its path`);
      continue;
    }
    const assertions = file.assertionResults ?? [];
    if (!Array.isArray(assertions)) {
      problems.push(`${reportPath}: ${file.name} assertionResults is not a list`);
      continue;
    }
    let sawFailed = false;
    for (const assertion of assertions) {
      const status = kind(assertion?.status);
      if (status === 'failed') sawFailed = true;
      const name =
        typeof assertion?.fullName === 'string' && assertion.fullName ? assertion.fullName : assertion?.title;
      if (typeof name !== 'string' || name === '') {
        problems.push(`${reportPath}: ${file.name} has a test with no name`);
        continue;
      }
      found.push({ file: file.name, name, status });
    }
    if (file.status === 'failed' && !sawFailed) {
      const message =
        typeof file.message === 'string' && file.message ? file.message : 'file failed before any test ran';
      found.push({ file: file.name, name: message, status: 'failed' });
    }
  }
  return found;
}

function specStatus(spec) {
  const tests = spec && Array.isArray(spec.tests) ? spec.tests : [];
  if (tests.length === 0) return 'skipped';
  let sawFail = false;
  let sawUnknown = false;
  let sawPass = false;
  for (const test of tests) {
    const status = kind(test?.status);
    if (status === 'failed') sawFail = true;
    else if (status === 'passed') sawPass = true;
    else if (status === 'unknown') sawUnknown = true;
  }
  if (sawFail) return 'failed';
  if (sawUnknown) return 'unknown';
  if (sawPass) return 'passed';
  return 'skipped';
}

function walkSuite(suite, titles, inheritedFile, found) {
  if (!suite || typeof suite !== 'object') return;
  const file = typeof suite.file === 'string' && suite.file ? suite.file : inheritedFile;
  const title = typeof suite.title === 'string' ? suite.title : '';
  const next = title === '' ? titles : [...titles, title];
  for (const spec of Array.isArray(suite.specs) ? suite.specs : []) {
    const specTitle = spec && typeof spec.title === 'string' ? spec.title : '';
    const name = [...next, specTitle].filter((part) => part !== '').join(' ');
    found.push({ file, name, status: specStatus(spec) });
  }
  for (const child of Array.isArray(suite.suites) ? suite.suites : []) walkSuite(child, next, file, found);
}

function errorText(error) {
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && typeof error.message === 'string') return error.message;
  return '';
}

function collectPlaywright(report) {
  const found = [];
  // The top suite of a file is the file itself; its title is not part of the test name.
  for (const suite of report.suites) {
    if (!suite || typeof suite !== 'object') continue;
    const file = typeof suite.file === 'string' ? suite.file : '';
    for (const spec of Array.isArray(suite.specs) ? suite.specs : []) {
      const specTitle = spec && typeof spec.title === 'string' ? spec.title : '';
      found.push({ file, name: specTitle, status: specStatus(spec) });
    }
    for (const child of Array.isArray(suite.suites) ? suite.suites : []) walkSuite(child, [], file, found);
  }
  const errors = Array.isArray(report.errors)
    ? report.errors.map((error) => errorText(error) || 'unknown run error')
    : [];
  return { found, errors };
}

function parseReport(value, reportPath) {
  const problems = [];
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { problems: [`${reportPath}: expected an object`], found: [], errors: [] };
  }
  if (Array.isArray(value.testResults)) {
    return { problems, found: collectVitest(value, reportPath, problems), errors: [] };
  }
  if (Array.isArray(value.suites)) {
    const collected = collectPlaywright(value);
    return { problems, found: collected.found, errors: collected.errors };
  }
  return { problems: [`${reportPath}: expected a Vitest or Playwright report`], found: [], errors: [] };
}

function findResult(found, entry) {
  const rank = { passed: 0, skipped: 1, unknown: 2, failed: 3 };
  let best = null;
  let bestRank = -1;
  for (const test of found) {
    if (test.name !== entry.name || !filesMatch(test.file, entry.file)) continue;
    const score = rank[test.status] ?? 2;
    if (score > bestRank) {
      best = test;
      bestRank = score;
    }
  }
  return best;
}

function countsOf(found) {
  const counts = { passed: 0, failed: 0, skipped: 0 };
  for (const test of found) {
    if (test.status === 'passed') counts.passed += 1;
    else if (test.status === 'skipped') counts.skipped += 1;
    else counts.failed += 1;
  }
  return counts;
}

function compare(found, runErrors, entries) {
  const problems = runErrors.map((error) => `run error: ${error}`);
  const allowed = [];
  const used = new Set();
  for (const entry of entries) {
    const hit = findResult(found, entry);
    if (!hit || hit.status === 'skipped' || hit.status === 'unknown') {
      problems.push(`${entry.file} ${entry.name} is on the list but did not run`);
      continue;
    }
    used.add(hit);
    if (hit.status === 'failed') {
      allowed.push(`${entry.file} ${entry.name} (${entry.issue})`);
      continue;
    }
    if (!entry.allowPass) problems.push(`remove ${entry.file} ${entry.name} from the list`);
  }
  for (const test of found) {
    if (used.has(test)) continue;
    if (test.status === 'failed' || test.status === 'unknown') problems.push(`new failure: ${test.file} ${test.name}`);
  }
  return { ok: problems.length === 0, allowed, problems, ...countsOf(found) };
}

/** `allowed` lists the failures the list permitted. `allowPass` entries may pass.
 *  A skipped entry did not run, whether or not it is `allowPass`.
 *  `vitestExit` is the Vitest process status. A non-zero status with no failing test is an
 *  error outside any test. Listed failures still pass the check, as they do when the status is 0. */
export function checkKnownFailures(reportPath, listPath, vitestExit) {
  const report = readJson(reportPath);
  const list = readJson(listPath);
  const problems = [];
  if (report.error) problems.push(report.error);
  if (list.error) problems.push(list.error);
  if (problems.length) return { ok: false, allowed: [], problems, passed: 0, failed: 0, skipped: 0 };

  const parsedList = parseList(list.value, listPath);
  const parsedReport = parseReport(report.value, reportPath);
  const schema = [...parsedList.problems, ...parsedReport.problems];
  if (schema.length) return { ok: false, allowed: [], problems: schema, passed: 0, failed: 0, skipped: 0 };
  const result = compare(parsedReport.found, parsedReport.errors, parsedList.entries);
  if (result.passed + result.failed + result.skipped === 0) {
    result.problems.push('the report has no tests');
    result.ok = false;
  }
  // Exit 1 is the status Vitest uses for a failed test. Anything higher is a failure of the run itself.
  if (typeof vitestExit === 'number' && vitestExit > 1) {
    result.problems.push(`Vitest exited ${vitestExit}`);
    result.ok = false;
  } else if (typeof vitestExit === 'number' && vitestExit !== 0 && result.failed === 0) {
    result.problems.push('Vitest exited non-zero with an error outside any test');
    result.ok = false;
  }
  return result;
}

function parseArgs(argv) {
  let report;
  let list;
  let vitestExit;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--report' || arg === '--list' || arg === '--vitest-exit') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error(arg === '--vitest-exit' ? '--vitest-exit needs an exit code' : `${arg} needs a path`);
      }
      i += 1;
      if (arg === '--report') {
        if (report !== undefined) throw new Error('--report was given more than once');
        report = value;
      } else if (arg === '--list') {
        if (list !== undefined) throw new Error('--list was given more than once');
        list = value;
      } else {
        if (vitestExit !== undefined) throw new Error('--vitest-exit was given more than once');
        if (!/^(0|[1-9][0-9]*)$/.test(value)) throw new Error(`--vitest-exit must be a whole number; got ${value}`);
        vitestExit = Number(value);
      }
      continue;
    }
    if (arg.startsWith('--')) throw new Error(`Unknown flag ${arg}`);
    throw new Error(`Unexpected argument ${arg}`);
  }
  if (report === undefined) throw new Error('--report is required');
  if (list === undefined) throw new Error('--list is required');
  return { report, list, vitestExit };
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
  const result = checkKnownFailures(args.report, args.list, args.vitestExit);
  console.log(`${result.passed} passed, ${result.failed} failed, ${result.skipped} skipped`);
  for (const line of result.allowed) console.log(line);
  for (const problem of result.problems) console.error(problem);
  if (!result.ok) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
