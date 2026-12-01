import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  defaultIndexPath,
  encodeProjectPath,
  isInside,
  pathKey,
  projectId,
  selfAndAncestors,
} from '../../../../src/main/brain/index/paths';
import { chunkText } from '../../../../src/main/brain/index/text';

describe('projectId', () => {
  it('keeps the ids of existing projects: the SHA-1 of the comparable absolute path, 16 hex characters', () => {
    expect(projectId('C:\\Work\\Example')).toBe(
      createHash('sha1').update('c:\\work\\example').digest('hex').slice(0, 16),
    );
  });
  it('the CLI and the app agree on . and on a trailing slash', () => {
    expect(projectId('.')).toBe(projectId(resolve('.')));
    expect(projectId('C:\\Work\\Example\\')).toBe(projectId('c:/work/example'));
  });
  it('names the default index file with the same id', () => {
    expect(defaultIndexPath('.').endsWith(`${projectId(resolve('.'))}.db`)).toBe(true);
  });
  it('tells two folders apart', () => {
    expect(projectId('C:\\Work\\Example')).not.toBe(projectId('C:\\Work\\Example2'));
  });
  it('a rooted path with no drive gets the current drive, as resolve gives it', () => {
    expect(projectId('\\work\\app')).toBe(projectId(resolve('\\work\\app')));
    expect(projectId('\\work\\app')).not.toBe(createHash('sha1').update('\\work\\app').digest('hex').slice(0, 16));
  });
  it('a drive path and a UNC path are taken as typed', () => {
    expect(projectId('E:\\work\\app')).toBe(createHash('sha1').update('e:\\work\\app').digest('hex').slice(0, 16));
    expect(projectId('\\\\server\\share\\app')).toBe(projectId('//server/share/app'));
  });
});

describe('pathKey / isInside (Windows rules)', () => {
  it('treats casing, slash style and trailing separators as the same folder', () => {
    expect(pathKey('C:/Users/Dev/Example App/')).toBe(pathKey('c:\\users\\dev\\example app'));
  });

  it('accepts the folder itself and anything below it', () => {
    expect(isInside('c:\\Work\\EXAMPLE', 'C:\\work\\example')).toBe(true);
    expect(isInside('C:\\work\\example\\scripts\\research\\.cache', 'C:\\work\\example')).toBe(true);
  });

  it('rejects siblings sharing a name prefix, parent folders and other drives', () => {
    expect(isInside('C:\\work\\example2', 'C:\\work\\example')).toBe(false);
    expect(isInside('C:\\work\\example-old', 'C:\\work\\example')).toBe(false);
    expect(isInside('C:\\work', 'C:\\work\\example')).toBe(false);
    expect(isInside('D:\\work\\example', 'C:\\work\\example')).toBe(false);
  });

  it('handles spaces, mixed separators and the long-path prefix', () => {
    expect(
      isInside('\\\\?\\C:\\Users\\Dev\\OneDrive - Example Inc\\App\\src', 'C:/Users/dev/OneDrive - Example Inc/App'),
    ).toBe(true);
  });
});

describe('encodeProjectPath', () => {
  it('matches how Claude Code names history folders', () => {
    expect(encodeProjectPath('C:\\Users\\dev\\OneDrive - Example Inc\\App')).toBe(
      'C--Users-dev-OneDrive---Example-Inc-App',
    );
  });
});

describe('selfAndAncestors', () => {
  it('walks up to the drive root', () => {
    expect(selfAndAncestors('C:\\a\\b\\')).toEqual(['C:\\a\\b', 'C:\\a', 'C:\\']);
  });
});

describe('chunkText', () => {
  it('keeps short text whole and splits long text at paragraph breaks', () => {
    expect(chunkText('one\n\ntwo', 2000)).toEqual(['one\n\ntwo']);
    const parts = chunkText(['a'.repeat(15), 'b'.repeat(15), 'c'.repeat(15)].join('\n\n'), 20);
    expect(parts).toEqual(['a'.repeat(15), 'b'.repeat(15), 'c'.repeat(15)]);
    expect(chunkText('x'.repeat(45), 20)).toEqual(['x'.repeat(20), 'x'.repeat(20), 'x'.repeat(5)]);
  });

  it('cuts a long paragraph at line breaks or spaces, never inside a word', () => {
    const words = Array.from({ length: 300 }, (_, i) => `Manager-of-vendor-${i}`).join(' ');
    const byWord = chunkText(words, 100);
    expect(byWord.every((c) => c.length <= 100)).toBe(true);
    expect(byWord.join(' ')).toBe(words);
    const lines = Array.from({ length: 40 }, (_, i) => `line ${String(i).padStart(2, '0')} ${'z'.repeat(22)}`).join(
      '\n',
    );
    expect(chunkText(lines, 100).every((c) => c.split('\n').every((l) => /^line \d\d z{22}$/.test(l)))).toBe(true);
  });

  it('refuses a budget below one instead of looping forever', () => {
    for (const max of [0, -5, Number.NaN])
      expect(() => chunkText('a long paragraph', max), String(max)).toThrow(RangeError);
  });
});
