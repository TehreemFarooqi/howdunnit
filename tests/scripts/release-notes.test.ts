import { tempDir } from '../helpers/temp';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { releaseNotes, releaseTitle, sectionFor } from '../../scripts/release-notes.mjs';
import { fromRoot } from '../helpers/paths';

const script = fromRoot('scripts/release-notes.mjs');

const CHANGELOG = `# Changelog

Intro text.

## [0.2.0] - 2026-12-01 · Second release

### Added
- Two.

## [0.1.0] - 2026-11-24 · First public release for Windows

First line.

### Added
- One.

## [0.1.0-alpha.2] - 2026-11-22

Older.
`;

describe('sectionFor', () => {
  it('returns the text from the version heading to the next version heading, and nothing else', () => {
    const s = sectionFor(CHANGELOG, '0.1.0');
    expect(s).not.toBeNull();
    expect(s!.body).toBe('First line.\n\n### Added\n- One.');
    expect(s!.body).not.toContain('Older');
    expect(s!.body).not.toContain('Two.');
  });

  it('does not take 0.1.0 for 0.1.0-alpha.2, and accepts a leading v', () => {
    expect(sectionFor(CHANGELOG, '0.1.0-alpha.2')!.body).toBe('Older.');
    expect(sectionFor(CHANGELOG, 'v0.1.0')!.title).toBe('First public release for Windows');
  });

  it('gives a null title when the heading has none, and null when the version is missing', () => {
    expect(sectionFor(CHANGELOG, '0.1.0-alpha.2')!.title).toBeNull();
    expect(sectionFor(CHANGELOG, '9.9.9')).toBeNull();
  });

  it('reads the last section to the end of the file and copes with CRLF', () => {
    expect(sectionFor(CHANGELOG.replace(/\n/g, '\r\n'), '0.1.0')!.body).toBe('First line.\n\n### Added\n- One.');
  });

  it('refuses a section with no text', () => {
    expect(sectionFor('## [1.0.0] - 2026-01-01\n\n## [0.9.0] - 2025-01-01\nx\n', '1.0.0')).toBeNull();
  });
});

describe('releaseTitle', () => {
  it('is the version without the v, then the heading title when there is one', () => {
    expect(releaseTitle('v0.1.0', 'First public release for Windows')).toBe(
      'howdunnit 0.1.0 · First public release for Windows',
    );
    expect(releaseTitle('v0.1.0-alpha.2', null)).toBe('howdunnit 0.1.0-alpha.2');
  });
});

describe('releaseNotes', () => {
  it('returns title and notes, and throws when the section is missing', () => {
    expect(releaseNotes(CHANGELOG, 'v0.1.0')).toEqual({
      title: 'howdunnit 0.1.0 · First public release for Windows',
      notes: 'First line.\n\n### Added\n- One.\n',
    });
    expect(() => releaseNotes(CHANGELOG, 'v3.0.0')).toThrow(/3\.0\.0/);
  });
});

describe('command line', () => {
  it('writes the notes file, prints the title, and fails on a missing section', () => {
    const dir = tempDir('relnotes-');
    try {
      const log = join(dir, 'CHANGELOG.md');
      const out = join(dir, 'notes.md');
      writeFileSync(log, CHANGELOG);
      const title = execFileSync(process.execPath, [script, 'v0.1.0', '--changelog', log, '--out', out], {
        encoding: 'utf8',
      }).trim();
      expect(title).toBe('howdunnit 0.1.0 · First public release for Windows');
      expect(readFileSync(out, 'utf8')).toBe('First line.\n\n### Added\n- One.\n');
      expect(() =>
        execFileSync(process.execPath, [script, 'v8.0.0', '--changelog', log, '--out', out], { stdio: 'pipe' }),
      ).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
