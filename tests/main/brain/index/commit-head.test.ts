import { describe, expect, it } from 'vitest';
import { docsOf } from '../../../../src/main/brain/index/git';
import { MAX_BRANCH_CHARS } from '../../../../src/main/brain/index/commit-branch';

const record = (subject: string, body = '') => ({
  sha: 'a'.repeat(40),
  date: '2026-10-01T10:00:00+00:00',
  subject,
  body,
});
const firstLine = (text: string): string => text.split('\n')[0]!;

describe('the head line of a commit document', () => {
  it('cuts a long subject on a character boundary, so an emoji at the cut is never split', () => {
    const subject = `${'a'.repeat(299)}\u{1F600}${'b'.repeat(50)}`; // the pair starts at index 299, so a cut at 300 UTF-16 units splits it
    const docs = docsOf(record(subject));
    for (const d of docs) expect(d.text.isWellFormed()).toBe(true);
    // Nothing of the subject is lost: the head holds the first part, the body the rest.
    const all = docs.map((d) => d.text).join('\n');
    expect(all).toContain('\u{1F600}');
    expect(all.endsWith('b'.repeat(50))).toBe(true);
  });

  it('indexes a commit on the longest branch name with the longest head, and the body keeps a real budget', () => {
    const branch = 'x'.repeat(MAX_BRANCH_CHARS);
    const docs = docsOf(record('s'.repeat(1000), `${'word '.repeat(1000)}`), branch);
    expect(docs.length).toBeGreaterThan(1);
    for (const d of docs) {
      expect(firstLine(d.text).length).toBeLessThan(1000);
      expect(d.text.length).toBeLessThanOrEqual(2000);
      expect(d.text).toContain(branch);
    }
  });
});
