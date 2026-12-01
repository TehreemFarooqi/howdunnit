// Licence allowlist over package-lock.json. No dependency. Production packages whose licence is
// outside the allowlist, or that cannot be evaluated, fail the run; dev-only ones are warnings.
// A production package passes by exception only if the exception names the package, its exact
// version and its exact licence string.
// Usage: node scripts/check-licenses.mjs [path/to/package-lock.json]
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ALLOWED = ['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', '0BSD', 'CC0-1.0', 'BlueOak-1.0.0'];

export function normalizeLicense(value) {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) {
    // A legacy array has no defined meaning (OR vs AND): keep the values visible, never evaluate them.
    const parts = value.map(normalizeLicense).filter(Boolean);
    return parts.length ? parts.join(', ') : undefined;
  }
  if (value && typeof value === 'object' && typeof value.type === 'string') return value.type.trim();
  return undefined;
}

function tokenize(text) {
  const tokens = [];
  const re = /\s*(\(|\)|[A-Za-z0-9.+-]+)/y;
  let pos = 0;
  while (pos < text.length) {
    re.lastIndex = pos;
    const m = re.exec(text);
    if (!m) {
      if (text.slice(pos).trim() === '') break;
      return null; // a character SPDX does not allow
    }
    tokens.push(m[1]);
    pos = re.lastIndex;
  }
  return tokens;
}

/**
 * SPDX licence expression: AND binds tighter than OR, parentheses group. Returns
 * 'allowed', 'denied' or 'review' (empty, malformed, or uses WITH, which is not evaluated).
 */
export function evaluateLicense(expression, allowed = ALLOWED) {
  if (typeof expression !== 'string' || !expression.trim()) return 'review';
  const tokens = tokenize(expression);
  if (!tokens || tokens.length === 0) return 'review';
  let i = 0;
  const KEYWORDS = new Set(['AND', 'OR', 'WITH']);

  // Each parse function returns true/false (allowed or not) or throws on a malformed expression.
  const fail = () => {
    throw new Error('unparseable');
  };
  function parseOr() {
    let result = parseAnd();
    while (tokens[i] === 'OR') {
      i++;
      const right = parseAnd(); // always parse the right side so malformed input throws
      result = result || right;
    }
    return result;
  }
  function parseAnd() {
    let result = parseAtom();
    while (tokens[i] === 'AND') {
      i++;
      const right = parseAtom();
      result = result && right;
    }
    return result;
  }
  function parseAtom() {
    const t = tokens[i];
    if (t === undefined) return fail();
    if (t === '(') {
      i++;
      const inner = parseOr();
      if (tokens[i] !== ')') return fail();
      i++;
      return inner;
    }
    if (t === ')' || KEYWORDS.has(t)) return fail(); // WITH is not evaluated: needs review
    i++;
    return allowed.includes(t);
  }

  try {
    const result = parseOr();
    if (i !== tokens.length) return 'review';
    return result ? 'allowed' : 'denied';
  } catch {
    return 'review';
  }
}

export function isAllowed(expression, allowed = ALLOWED) {
  return evaluateLicense(expression, allowed) === 'allowed';
}

// Licences no exception can admit: copyleft, source-available, and "no licence".
const NEVER = /^(GPL|LGPL|AGPL|SSPL|PolyForm|UNLICENSED$)/i;
function neverListed(license) {
  if (!license || !license.trim()) return true;
  return license.split(/[^A-Za-z0-9.+-]+/).some((t) => NEVER.test(t));
}

function validateExceptions(exceptions) {
  for (const e of exceptions) {
    const label = `${e?.name}@${e?.version}`;
    for (const field of ['name', 'version', 'license', 'reason', 'approved']) {
      if (typeof e?.[field] !== 'string' || !e[field].trim()) {
        throw new Error(`License exception ${label} needs a non-empty "${field}"`);
      }
    }
  }
}

function packageName(path) {
  const marker = 'node_modules/';
  return path.slice(path.lastIndexOf(marker) + marker.length);
}

/** exceptions: [{ name, version, license, reason, approved }]. All three of name, version, license must match. */
export function checkLock(lock, { allowed = ALLOWED, exceptions = [] } = {}) {
  if (!lock || typeof lock.packages !== 'object' || lock.packages === null) {
    throw new Error('Lockfile has no "packages" object: expected package-lock.json with lockfileVersion 2 or 3');
  }
  validateExceptions(exceptions);
  const failures = [];
  const warnings = [];
  const used = new Set();
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (path === '' || entry.link) continue;
    const name = entry.name ?? packageName(path);
    const license = normalizeLicense(entry.license);
    const status = evaluateLicense(license, allowed);
    if (status === 'allowed') continue;
    const row = { name, version: entry.version ?? '?', license: license ?? '(none)', status };
    if (entry.dev) {
      warnings.push(row);
      continue;
    }
    // An exception covers a denied licence only; an unparseable licence always needs a human review.
    const match =
      status === 'denied' && !neverListed(license)
        ? exceptions.find((e) => e.name === name && e.version === row.version && e.license === license)
        : undefined;
    if (match) used.add(match);
    else failures.push(row);
  }
  return { failures, warnings, unusedExceptions: exceptions.filter((e) => !used.has(e)) };
}

function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const lockPath = resolve(process.argv[2] ?? join(here, '..', 'package-lock.json'));
  const exceptionsPath = join(here, 'license-exceptions.json');
  const exceptions = existsSync(exceptionsPath) ? JSON.parse(readFileSync(exceptionsPath, 'utf8')) : [];
  const { failures, warnings, unusedExceptions } = checkLock(JSON.parse(readFileSync(lockPath, 'utf8')), {
    exceptions,
  });

  const show = (rows) => rows.map((r) => `  ${r.name}@${r.version}  ${r.license}  [${r.status}]`).join('\n');
  if (warnings.length) console.log(`Dev-only packages outside the allowlist (warning):\n${show(warnings)}`);
  if (unusedExceptions.length) {
    console.log(
      'Exceptions that match no installed package (remove them or re-review):\n' +
        unusedExceptions.map((e) => `  ${e.name}@${e.version} ${e.license}`).join('\n'),
    );
  }
  if (failures.length) {
    console.error(`Production packages that need a decision (allowlist: ${ALLOWED.join(', ')}):\n${show(failures)}`);
    process.exit(1);
  }
  console.log(
    `Licence check passed (${warnings.length} dev-only warning(s), ${exceptions.length - unusedExceptions.length} named exception(s) used).`,
  );
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) main();
