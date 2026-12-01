import { tempDir } from '../../../helpers/temp';
import { REAL_GIT_LIMIT } from '../../../helpers/real-git-limit';
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { attrRunnerOver, linguistMarks, type AttrRunner } from '../../../../src/main/brain/index/gitattributes';
import { GIT_LIST_MAX_BUFFER } from '../../../../src/main/brain/index/git';

describe('linguistMarks', { timeout: REAL_GIT_LIMIT }, () => {
  it('gives git a finite buffer of four list buffers, because the buffer also holds stderr', async () => {
    const seen: number[] = [];
    await attrRunnerOver(async (_file, _args, options) => {
      seen.push(options.maxBuffer);
      return { stdout: '' };
    })('/r', 'a');
    expect(seen).toEqual([4 * GIT_LIST_MAX_BUFFER]);
    expect(Number.isFinite(seen[0])).toBe(true);
  });

  it('marks generated and vendored paths, and records -linguist-vendored as a re-include', async () => {
    const root = tempDir('attr-');
    execFileSync('git', ['-C', root, 'init', '-q']);
    mkdirSync(join(root, 'gen'));
    mkdirSync(join(root, 'lib'));
    writeFileSync(
      join(root, '.gitattributes'),
      'gen/** linguist-generated\nlib/jquery.js linguist-vendored\nlib/keep.js -linguist-vendored\n',
    );
    const { marks, reincluded } = await linguistMarks(root, ['gen/a.ts', 'lib/jquery.js', 'lib/keep.js', 'src/b.ts']);
    expect(marks.get('gen/a.ts')).toBe('generated');
    expect(marks.get('lib/jquery.js')).toBe('vendored');
    expect(marks.has('lib/keep.js')).toBe(false);
    expect(reincluded.has('lib/keep.js')).toBe(true);
    expect(marks.has('src/b.ts')).toBe(false);
    expect(reincluded.has('src/b.ts')).toBe(false);
  });

  it('returns empty results outside a git repository', async () => {
    const root = tempDir('attr-none-');
    const { marks, reincluded } = await linguistMarks(root, ['a.ts']);
    expect(marks.size + reincluded.size).toBe(0);
  });

  it('sends 5,000 paths through one process call', async () => {
    let calls = 0;
    const runner: AttrRunner = async () => {
      calls++;
      return '';
    };
    const rels = Array.from({ length: 5000 }, (_, i) => `src/f${i}.ts`);
    await linguistMarks('.', rels, runner);
    expect(calls).toBe(1);
  });

  it('parses true, set, unset, false and unspecified; generated wins when both are set', async () => {
    const row = (p: string, a: string, v: string): string => `${p}\0${a}\0${v}\0`;
    const out = [
      row('a', 'linguist-generated', 'true'),
      row('a', 'linguist-vendored', 'unspecified'),
      row('b', 'linguist-generated', 'unspecified'),
      row('b', 'linguist-vendored', 'unset'),
      row('c', 'linguist-generated', 'false'),
      row('c', 'linguist-vendored', 'unspecified'),
      row('d', 'linguist-generated', 'set'),
      row('d', 'linguist-vendored', 'set'),
      row('e', 'linguist-generated', 'unspecified'),
      row('e', 'linguist-vendored', 'set'),
    ].join('');
    const { marks, reincluded } = await linguistMarks('.', ['a', 'b', 'c', 'd', 'e'], async () => out);
    expect([...marks]).toEqual([
      ['a', 'generated'],
      ['d', 'generated'],
      ['e', 'vendored'],
    ]);
    expect([...reincluded].sort()).toEqual(['b', 'c']);
  });
});
