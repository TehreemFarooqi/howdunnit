import { describe, expect, it } from 'vitest';
import { OFF_BRANCH_LIKE, commitHeadLine, parseCommitHead } from '../../../../src/main/brain/index/commit-branch';
import {
  TITLE_LOCATOR_LIKE,
  memoryNoteBody,
  memoryNoteText,
  sessionTitleDoc,
  sessionTitleOf,
} from '../../../../src/main/brain/index/doc-text';

const SUBJECTS = ['plain', 'with (parens) inside', 'a: colon', 'ends with )', 'emoji 👍🏽', ''];

describe('stored text formats', () => {
  it.each(SUBJECTS)('reads back the head it writes: %j', (subject) => {
    const on = commitHeadLine('a1b2c3d4e5f6', '2026-03-04T10:00:00+01:00', subject);
    expect(parseCommitHead(on)).toEqual({ sha: 'a1b2c3d', inner: '2026-03-04', subject, date: '2026-03-04' });
    const off = commitHeadLine('a1b2c3d4e5f6', '2026-03-04T10:00:00Z', subject, 'feature/x.y');
    expect(parseCommitHead(off)).toMatchObject({ subject, date: '2026-03-04', branch: 'feature/x.y' });
  });

  it('writes and reads memory notes and session titles', () => {
    expect(memoryNoteBody(memoryNoteText('n.md', 'a\nb'))).toBe('a\nb');
    expect(sessionTitleOf(sessionTitleDoc('s1', 'Queue').text)).toBe('Queue');
    expect(sessionTitleDoc('s1', 'Queue').locator).toBe('s1#title');
  });

  it('the LIKE patterns the queries use match the text that is written, and only that', () => {
    const like = (pattern: string, text: string): boolean => {
      const parts = pattern.split('%');
      return text.startsWith(parts[0]!) && text.endsWith(parts.at(-1)!) && parts.every((part) => text.includes(part));
    };
    expect(like(OFF_BRANCH_LIKE, commitHeadLine('a1b2c3d4e5f6', '2026-03-04T10:00:00Z', 'fix', 'feature/x'))).toBe(
      true,
    );
    expect(like(OFF_BRANCH_LIKE, commitHeadLine('a1b2c3d4e5f6', '2026-03-04T10:00:00Z', 'fix'))).toBe(false);
    expect(like(TITLE_LOCATOR_LIKE, sessionTitleDoc('s1', 'Queue').locator)).toBe(true);
    expect(like(TITLE_LOCATOR_LIKE, 's1#other')).toBe(false);
  });
});
