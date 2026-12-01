import { tempDir } from '../helpers/temp';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkTarget, commitPlan, makeSample, sampleFiles } from '../../scripts/make-sample.mjs';

let tmp: string;
beforeEach(() => {
  tmp = tempDir('make-sample-');
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe('the commit plan', () => {
  it('has a history of several commits, dated in order', () => {
    const plan = commitPlan();
    expect(plan.length).toBeGreaterThanOrEqual(5);
    const dates = plan.map((c) => c.date);
    expect([...dates].sort()).toEqual(dates);
    for (const d of dates) expect(Number.isNaN(Date.parse(d)), d).toBe(false);
  });

  it('carries the why of the queue change and of the proration change in commit bodies', () => {
    const plan = commitPlan();
    const queue = plan.find((c) => /Postgres/.test(c.subject) && /Redis/.test(c.subject));
    expect(queue?.body.length).toBeGreaterThan(80);
    const proration = plan.find((c) => /calendar days/.test(c.subject));
    expect(proration?.body.length).toBeGreaterThan(80);
    expect(plan.some((c) => /Redis/.test(c.subject) && /Add/.test(c.subject))).toBe(true);
  });
});

describe('the files', () => {
  const files = sampleFiles();

  it('holds a small project with source files and the facts of the demo project', () => {
    const src = [...files.keys()].filter((p) => p.startsWith('src/'));
    expect(src.length).toBeGreaterThanOrEqual(5);
    expect(files.get('src/invoice.ts')).toMatch(/calendar days/);
    expect(files.get('src/queue.ts')).toContain('FOR UPDATE SKIP LOCKED');
    expect(files.has('src/scheduler.ts')).toBe(true);
    expect(files.get('scripts/ship.py')).toContain('--rollback');
    expect(JSON.parse(files.get('config/app.json')!)).toBeTypeOf('object');
  });

  it('has the three questions in its README, and no secrets, no .env and no carriage returns', () => {
    const readme = files.get('README.md')!;
    expect(JSON.parse(files.get('package.json')!).name).toEqual(expect.any(String));
    expect(readme).toContain('defines no GDPR data retention period');
    for (const q of [
      'How is proration calculated?',
      'Why did we move off Redis?',
      'What is our GDPR data retention period?',
    ])
      expect(readme).toContain(q);
    expect([...files.keys()].some((p) => /(^|\/)\.env/.test(p))).toBe(false);
    for (const [path, text] of files) {
      expect(text, path).not.toMatch(/\r/);
      expect(text, path).not.toMatch(/(sk-|whsec_|AKIA|BEGIN [A-Z ]*PRIVATE KEY)/);
    }
  });

  it('does not keep the Redis queue or the business-day count in the final files', () => {
    expect(files.get('src/queue.ts')).not.toContain('rpop');
    expect(files.get('src/calendar.ts')).not.toContain('businessDays');
  });
});

describe('checkTarget', () => {
  it('accepts a folder that does not exist or is empty, and refuses one with anything in it', () => {
    expect(() => checkTarget(join(tmp, 'new'))).not.toThrow();
    mkdirSync(join(tmp, 'empty'));
    expect(() => checkTarget(join(tmp, 'empty'))).not.toThrow();
    mkdirSync(join(tmp, 'full'));
    writeFileSync(join(tmp, 'full', 'x.txt'), 'x');
    expect(() => checkTarget(join(tmp, 'full'))).toThrow(/not empty/);
  });
});

describe('makeSample', { timeout: 30_000 }, () => {
  it('writes the project and a git history with the author and dates fixed, whatever the machine git config says', () => {
    const dir = join(tmp, 'sample');
    const { commits } = makeSample(dir);
    const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });

    expect(commits).toBe(commitPlan().length);
    expect(git('rev-list', '--count', 'HEAD').trim()).toBe(String(commits));
    expect(git('status', '--porcelain').trim()).toBe('');
    expect(git('log', '--format=%an <%ae>').split('\n').filter(Boolean)).toEqual(
      Array(commits).fill('Sample Dev <sample-dev@example.com>'),
    );
    expect(git('log', '--format=%cn <%ce>').split('\n').filter(Boolean)).toEqual(
      Array(commits).fill('Sample Dev <sample-dev@example.com>'),
    );
    const dates = git('log', '--format=%aI').trim().split('\n').reverse();
    expect([...dates].sort()).toEqual(dates);
    expect(git('log', '--grep=Postgres', '--format=%B').length).toBeGreaterThan(80);
    for (const [path, text] of sampleFiles()) expect(readFileSync(join(dir, path), 'utf8'), path).toBe(text);
  });

  it('refuses to write into a folder that has files in it', () => {
    mkdirSync(join(tmp, 'busy'));
    writeFileSync(join(tmp, 'busy', 'a.txt'), 'a');
    expect(() => makeSample(join(tmp, 'busy'))).toThrow(/not empty/);
    expect(existsSync(join(tmp, 'busy', '.git'))).toBe(false);
  });

  it('gives a sample whose own tests pass', () => {
    const dir = join(tmp, 'runs');
    makeSample(dir);
    execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--test', 'tests/*.test.ts'], {
      cwd: dir,
      stdio: 'pipe',
    });
  });
});

describe('when making the sample cannot finish', { timeout: 30_000 }, () => {
  it('names a path that is a file instead of failing with a raw system error', () => {
    const file = join(tmp, 'a-file');
    writeFileSync(file, 'x');
    expect(() => checkTarget(file)).toThrow(/is a file/);
  });

  it('says git is needed when git cannot be run, and leaves no half-made folder behind', () => {
    const target = join(tmp, 'sample');
    const saved = { PATH: process.env.PATH, Path: process.env.Path };
    process.env.PATH = '';
    process.env.Path = '';
    try {
      expect(() => makeSample(target)).toThrow(/git/i);
    } finally {
      process.env.PATH = saved.PATH;
      process.env.Path = saved.Path;
    }
    expect(existsSync(target)).toBe(false);
  });
});
