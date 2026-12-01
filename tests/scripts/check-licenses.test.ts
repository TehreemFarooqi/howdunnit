import { describe, expect, it } from 'vitest';
import { ALLOWED, checkLock, evaluateLicense, isAllowed, normalizeLicense } from '../../scripts/check-licenses.mjs';

describe('evaluateLicense (SPDX expressions)', () => {
  it('accepts every allowlisted id', () => {
    for (const id of ALLOWED) expect(evaluateLicense(id), id).toBe('allowed');
    expect(ALLOWED).toEqual([
      'MIT',
      'Apache-2.0',
      'BSD-2-Clause',
      'BSD-3-Clause',
      'ISC',
      '0BSD',
      'CC0-1.0',
      'BlueOak-1.0.0',
    ]);
  });

  it('OR passes when any side is allowed', () => {
    expect(evaluateLicense('MIT OR GPL-3.0')).toBe('allowed');
    expect(evaluateLicense('(GPL-3.0-only OR MIT)')).toBe('allowed');
    expect(evaluateLicense('GPL-3.0-only OR LGPL-3.0 OR BSD-3-Clause')).toBe('allowed');
    expect(evaluateLicense('GPL-3.0 OR AGPL-3.0')).toBe('denied');
  });

  it('AND needs every side allowed', () => {
    expect(evaluateLicense('(MIT AND BSD-3-Clause)')).toBe('allowed');
    expect(evaluateLicense('MIT AND Zlib')).toBe('denied');
  });

  it('respects parentheses: a denied AND-side defeats an allowed OR group', () => {
    expect(evaluateLicense('(MIT OR Apache-2.0) AND GPL-3.0')).toBe('denied');
    expect(evaluateLicense('(MIT OR GPL-3.0) AND Apache-2.0')).toBe('allowed');
  });

  it('AND binds tighter than OR', () => {
    expect(evaluateLicense('MIT OR GPL-3.0 AND Zlib')).toBe('allowed'); // MIT OR (GPL AND Zlib)
    expect(evaluateLicense('GPL-3.0 AND Zlib OR MIT')).toBe('allowed'); // (GPL AND Zlib) OR MIT
    expect(evaluateLicense('GPL-3.0 AND MIT OR Zlib')).toBe('denied'); // (GPL AND MIT) OR Zlib
  });

  it('denies licences outside the allowlist', () => {
    for (const bad of [
      'GPL-3.0',
      'AGPL-3.0-only',
      'PolyForm-Noncommercial-1.0.0',
      'Unlicense',
      'WTFPL',
      'Python-2.0',
      'CC-BY-4.0',
      'UNLICENSED',
      'mit',
    ]) {
      expect(evaluateLicense(bad), bad).toBe('denied');
    }
  });

  it('sends anything it cannot evaluate to review, never to allowed', () => {
    for (const odd of [
      'SEE LICENSE IN LICENSE',
      '(MIT',
      'MIT)',
      'MIT OR',
      'AND MIT',
      'MIT AND OR ISC',
      'MIT WITH Classpath-exception-2.0',
      '',
      '   ',
      '()',
      'MIT; GPL-3.0',
      'MIT or ISC',
      'MIT and ISC',
    ]) {
      expect(evaluateLicense(odd), JSON.stringify(odd)).toBe('review');
    }
    expect(evaluateLicense(undefined)).toBe('review');
    expect(evaluateLicense(null)).toBe('review');
    expect(isAllowed('SEE LICENSE IN LICENSE')).toBe(false);
  });
});

describe('normalizeLicense', () => {
  it('reads strings, legacy { type } objects and legacy arrays', () => {
    expect(normalizeLicense('MIT')).toBe('MIT');
    expect(normalizeLicense({ type: 'ISC', url: 'x' })).toBe('ISC');
    // A legacy array has no defined meaning (OR vs AND): keep the values visible but never evaluate them.
    expect(normalizeLicense([{ type: 'MIT' }, { type: 'Apache-2.0' }])).toBe('MIT, Apache-2.0');
    expect(evaluateLicense(normalizeLicense([{ type: 'MIT' }, { type: 'Apache-2.0' }]))).toBe('review');
    expect(normalizeLicense(undefined)).toBeUndefined();
    expect(normalizeLicense(42)).toBeUndefined();
  });
});

describe('checkLock', () => {
  const lock = {
    packages: {
      '': { name: 'howdunnit', license: 'MIT' },
      'node_modules/good': { version: '1.0.0', license: 'MIT' },
      'node_modules/bad-prod': { version: '2.0.0', license: 'GPL-3.0' },
      'node_modules/bad-dev': { version: '3.0.0', license: 'CC-BY-4.0', dev: true },
      'node_modules/none-prod': { version: '4.0.0' },
      'node_modules/@scope/pkg': { version: '5.0.0', license: 'Unlicense' },
      'node_modules/a/node_modules/nested-bad': { version: '6.0.0', license: 'AGPL-3.0' },
      'node_modules/odd-prod': { version: '7.0.0', license: 'SEE LICENSE IN LICENSE' },
      'node_modules/linked': { link: true, resolved: 'packages/linked' },
    },
  };
  const exception = {
    name: '@scope/pkg',
    version: '5.0.0',
    license: 'Unlicense',
    reason: 'Public-domain dedication.',
    approved: '2026-11-07',
  };

  it('fails production packages, warns for dev-only ones, skips the root and links', () => {
    const { failures, warnings } = checkLock(lock);
    expect(failures.map((r) => r.name).sort()).toEqual([
      '@scope/pkg',
      'bad-prod',
      'nested-bad',
      'none-prod',
      'odd-prod',
    ]);
    expect(warnings.map((r) => r.name)).toEqual(['bad-dev']);
    expect(failures.find((r) => r.name === 'none-prod')?.license).toBe('(none)');
    expect(failures.find((r) => r.name === 'odd-prod')?.status).toBe('review');
    expect(failures.find((r) => r.name === 'bad-prod')?.status).toBe('denied');
  });

  it('a named exception passes only for the exact name, exact version and exact licence', () => {
    expect(checkLock(lock, { exceptions: [exception] }).failures.map((r) => r.name)).not.toContain('@scope/pkg');
  });

  it('an exception for a different version fails', () => {
    const bumped = {
      packages: { ...lock.packages, 'node_modules/@scope/pkg': { version: '5.0.1', license: 'Unlicense' } },
    };
    const { failures } = checkLock(bumped, { exceptions: [exception] });
    expect(failures.map((r) => r.name)).toContain('@scope/pkg');
  });

  it('an exception for a different licence fails (a package that changed licence needs a new review)', () => {
    const relicensed = {
      packages: { ...lock.packages, 'node_modules/@scope/pkg': { version: '5.0.0', license: 'GPL-3.0' } },
    };
    const { failures } = checkLock(relicensed, { exceptions: [exception] });
    expect(failures.map((r) => r.name)).toContain('@scope/pkg');
  });

  it('an exception for another package name does not cover this one', () => {
    const { failures } = checkLock(lock, { exceptions: [{ ...exception, name: 'other' }] });
    expect(failures.map((r) => r.name)).toContain('@scope/pkg');
  });

  it('an exception cannot make an unparseable licence pass', () => {
    const { failures } = checkLock(lock, {
      exceptions: [{ ...exception, name: 'odd-prod', version: '7.0.0', license: 'SEE LICENSE IN LICENSE' }],
    });
    expect(failures.map((r) => r.name)).toContain('odd-prod');
  });

  it('reports exceptions that matched nothing', () => {
    const { unusedExceptions } = checkLock(lock, { exceptions: [exception, { ...exception, name: 'gone' }] });
    expect(unusedExceptions.map((e) => e.name)).toEqual(['gone']);
  });
});

describe('checkLock hardening', () => {
  const base = { reason: 'Why.', approved: '2026-11-07' };

  it('treats optional, devOptional and peer entries as production', () => {
    const lock = {
      packages: {
        '': {},
        'node_modules/opt': { version: '1.0.0', license: 'GPL-3.0', optional: true },
        'node_modules/devopt': { version: '1.0.0', license: 'GPL-3.0', devOptional: true },
        'node_modules/peer': { version: '1.0.0', license: 'GPL-3.0', peer: true },
        'node_modules/dev': { version: '1.0.0', license: 'GPL-3.0', dev: true },
      },
    };
    const { failures, warnings } = checkLock(lock);
    expect(failures.map((r) => r.name).sort()).toEqual(['devopt', 'opt', 'peer']);
    expect(warnings.map((r) => r.name)).toEqual(['dev']);
  });

  it('reports an npm alias under its real package name', () => {
    const lock = {
      packages: { '': {}, 'node_modules/alias': { name: 'real-pkg', version: '1.0.0', license: 'GPL-3.0' } },
    };
    expect(checkLock(lock).failures.map((r) => r.name)).toEqual(['real-pkg']);
  });

  it('no exception can admit a never-listed licence', () => {
    for (const license of [
      'GPL-3.0',
      'GPL-2.0-only',
      'LGPL-3.0',
      'AGPL-3.0-only',
      'SSPL-1.0',
      'PolyForm-Noncommercial-1.0.0',
      'UNLICENSED',
      'GPL-3.0 AND MIT',
    ]) {
      const lock = { packages: { '': {}, 'node_modules/x': { version: '1.0.0', license } } };
      const { failures } = checkLock(lock, { exceptions: [{ ...base, name: 'x', version: '1.0.0', license }] });
      expect(
        failures.map((r) => r.name),
        license,
      ).toEqual(['x']);
    }
  });

  it('a missing licence cannot be excepted', () => {
    const lock = { packages: { '': {}, 'node_modules/x': { version: '1.0.0' } } };
    const { failures } = checkLock(lock, { exceptions: [{ ...base, name: 'x', version: '1.0.0', license: '(none)' }] });
    expect(failures.map((r) => r.name)).toEqual(['x']);
  });

  it('rejects exceptions without a reason or approval date', () => {
    const lock = { packages: { '': {} } };
    const ex = { name: 'x', version: '1.0.0', license: 'Unlicense', ...base };
    expect(() => checkLock(lock, { exceptions: [{ ...ex, reason: '' }] })).toThrow(/reason/);
    expect(() => checkLock(lock, { exceptions: [{ ...ex, reason: '  ' }] })).toThrow(/reason/);
    expect(() => checkLock(lock, { exceptions: [{ ...ex, approved: '' }] })).toThrow(/approved/);
    const noApproved: Record<string, string> = { ...ex };
    delete noApproved.approved;
    expect(() => checkLock(lock, { exceptions: [noApproved as never] })).toThrow(/approved/);
  });

  it('throws a clear error when the lockfile has no packages object', () => {
    expect(() => checkLock({} as never)).toThrow(/packages/);
    expect(() => checkLock({ dependencies: {} } as never)).toThrow(/lockfileVersion/);
  });
});
