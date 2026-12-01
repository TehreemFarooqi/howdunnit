import { describe, expect, it } from 'vitest';
import { codeMarks } from '../../../../src/main/brain/understand/plain';
import { REGEX_BACKTRACK_CEILING_MS } from '../../../helpers/regex-ceiling';

// The check behind "the notes are explained, not pasted": it counts code blocks, code font and code expressions. The real names of tables,
// files, jobs and settings written inline are how a programmer explains, so they are never counted.

describe('codeMarks', () => {
  it('ignores URLs', () => {
    expect(codeMarks('See https://example.com/a_b/c?x=foo(1) for details.')).toEqual([]);
  });
  it('is fast on a long run of word characters', () => {
    const t = performance.now();
    expect(codeMarks('a'.repeat(200_000))).toEqual([]);
    expect(performance.now() - t).toBeLessThan(REGEX_BACKTRACK_CEILING_MS);
  });
  it('marks a code span once, not again for the name inside it', () => {
    expect(codeMarks('Reads `orders_pending` hourly.')).toEqual(['`orders_pending`']);
  });
  it('marks a fenced block as one mark', () => {
    expect(codeMarks('Text\n```ts\nconst a = 1;\nfoo_bar();\nx => y\n```\nmore')).toEqual(['code block']);
    expect(codeMarks('~~~\na\nb\n~~~')).toEqual(['code block']);
  });
  it('marks call notation but not plural forms', () => {
    expect(codeMarks('calls sendMail() then waits')).toEqual(['sendMail(']);
    expect(codeMarks('order(s) and box(es)')).toEqual([]);
  });
  it('marks operators', () => {
    expect(codeMarks('when count >= 3 && done')).toEqual(['>=', '&&']);
  });
  it('does not mark a real name written inline: underscore names, camel-case names, files, settings and statuses', () => {
    expect(
      codeMarks(
        'The retry_count setting and the NO_DATA status are read in sendMail by the rolloverHours job and the orders_pending table.',
      ),
    ).toEqual([]);
    expect(
      codeMarks(
        'It lives in src/main/queue.ts and is configured in docker-compose.yml, and the iOS app calls the OrderService.',
      ),
    ).toEqual([]);
  });
  it('scans every section the same way, headings aside', () => {
    expect(codeMarks('## Said in meetings\nuses `a_b` and x => y')).toEqual(['`a_b`', '=>']);
    expect(codeMarks('## The retry_count part\nplain')).toEqual([]);
  });
  it('leaves ordinary text alone', () => {
    expect(
      codeMarks(
        'Orders (one row per customer) are retried at most 3 times. See GitHub, PowerShell 7.2, version 2.0.0.1 and the file notes.txt.',
      ),
    ).toEqual([]);
    expect(codeMarks('Just plain sentences here.\nAnd more.')).toEqual([]);
  });
  it('gives a repeated mark one entry and cuts long marks to 60 characters', () => {
    expect(codeMarks('a `x` and `x` again')).toEqual(['`x`']);
    const long = `\`${'x'.repeat(80)}\``;
    const m = codeMarks(long);
    expect(m).toHaveLength(1);
    expect(m[0]).toHaveLength(60);
  });
});
