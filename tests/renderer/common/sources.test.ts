import { describe, expect, it } from 'vitest';
import { shownError, sourceLines, sourcesKey } from '../../../src/renderer/common/sources';
import type { Reference } from '../../../src/shared/types';

const code = (blockId: string, path: string, startLine = 1, endLine = 9): Reference => ({
  kind: 'code',
  blockId,
  path,
  startLine,
  endLine,
  date: '2026-10-01',
});
const page = (blockId: string, title: string, files: string[] = [], stale = false): Reference => ({
  kind: 'note',
  blockId,
  noteId: `n-${blockId}`,
  title,
  updatedAt: Date.UTC(2026, 10, 2),
  stale,
  files,
});
const hist = (blockId: string, over: Record<string, unknown> = {}): Reference =>
  ({
    kind: 'history',
    blockId,
    sessionId: `s-${blockId}`,
    title: 'Use a queue table for background jobs',
    date: '2026-10-21',
    excerpt: 'x',
    ...over,
  }) as Reference;

describe('sourceLines', () => {
  it('merges blocks of one file by path and drops the line ranges', () => {
    const lines = sourceLines(
      [code('S1', 'src/queue.ts', 7, 13), code('S2', 'src/queue.ts', 40, 60), code('S3', 'src/retry.ts')],
      true,
    );
    expect(lines.map((l) => l.text)).toEqual(['src/queue.ts', 'src/retry.ts']);
    expect(lines.every((l) => l.kind === 'file')).toBe(true);
  });

  it('lists the code files of the cited pages and code blocks, each once in the order first cited, and no page or history line', () => {
    const lines = sourceLines(
      [
        hist('S1'),
        page('S2', 'Billing', ['src/bill.ts', 'src/queue.ts']),
        code('S3', 'src/queue.ts'),
        page('S4', 'Queue', ['src/queue.ts', 'src/retry.ts'], true),
        code('S5', 'a.ts'),
      ],
      true,
    );
    expect(lines.map((l) => l.text)).toEqual(['src/bill.ts', 'src/queue.ts', 'src/retry.ts', 'a.ts']);
    expect(lines.every((l) => l.kind === 'file')).toBe(true);
  });

  it('lists the code files a cited decision record is tied to, as it does for a page', () => {
    const lines = sourceLines(
      [
        hist('S1', { status: 'implemented', files: ['src/queue.ts', 'src/worker.ts'] }),
        page('S2', 'Billing', ['src/queue.ts', 'src/bill.ts']),
      ],
      true,
    );
    expect(lines.map((l) => l.text)).toEqual(['src/queue.ts', 'src/worker.ts', 'src/bill.ts']);
  });

  it('gives nothing for a page with no linked files or a history item alone', () => {
    expect(sourceLines([page('S1', 'Billing'), hist('S2')], true)).toEqual([]);
  });

  it('makes a file a link only when there is a project', () => {
    expect(sourceLines([code('S1', 'src/queue.ts')], true)[0]).toMatchObject({ kind: 'file', path: 'src/queue.ts' });
    expect(sourceLines([code('S1', 'src/queue.ts')], false)[0]).toMatchObject({
      kind: 'file',
      text: 'src/queue.ts',
      path: null,
    });
  });

  it('turns markup-looking text, line breaks and control characters in a path into one tidy line of text', () => {
    const [line] = sourceLines([page('S1', 'Billing', ['<b>src</b>\nru\u0007n.ts'])], true);
    expect(line.text).toBe('<b>src</b> run.ts');
    // eslint-disable-next-line no-control-regex
    expect(/[\u0000-\u001f\u007f]/.test(line.text)).toBe(false);
  });

  it('keeps the real path for revealing even when the shown text was cleaned', () => {
    const [line] = sourceLines([code('S1', 'src/a\u0007b.ts')], true);
    expect(line.text).toBe('src/ab.ts');
    expect(line.path).toBe('src/a\u0007b.ts');
  });

  it('gives nothing for no references', () => {
    expect(sourceLines([], true)).toEqual([]);
  });
});

describe('sourceLines: hidden and invisible characters', () => {
  it('removes bidirectional overrides and isolates, zero-width characters and C1 controls', () => {
    const bad =
      '\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069\u200e\u200f\u061c\u200b\u200c\u200d\ufeff\u007f\u0080\u0085\u009f';
    expect(sourceLines([page('S1', 'Billing', [`src/bi${bad}ll.ts`])], true)[0].text).toBe('src/bill.ts');
    expect(sourceLines([code('S1', `src/a${bad}.ts`)], true)[0].text).toBe('src/a.ts');
  });

  it('also removes word joiners and invisible operators, the combining grapheme joiner, soft hyphens and tag characters', () => {
    const tags = String.fromCodePoint(0xe0000, 0xe0041, 0xe007f); // surrogate pairs
    const bad = `⁠⁡⁢⁣⁤͏­${tags}`;
    expect(sourceLines([code('S1', `src/a${bad}.ts`)], true)[0].text).toBe('src/a.ts');
    // Characters next to the removed range stay, and an astral letter is not damaged.
    expect(sourceLines([code('S1', `Plan \u{1d11e} ${tags}⁥`)], true)[0].text).toBe('Plan \u{1d11e} ⁥');
  });

  it('skips a source whose cleaned text is empty', () => {
    expect(sourceLines([code('S1', '\u202e\u200b\u0085'), page('S2', 'Billing', ['\u200b \u202e'])], true)).toEqual([]);
  });

  it('never cuts a surrogate pair when it cuts a long text', () => {
    for (const pad of [197, 198, 199, 200]) {
      const [line] = sourceLines([code('S1', `${'a'.repeat(pad)}\u{1F600}\u{1F600}\u{1F600}`)], true);
      expect(line.text.length).toBeLessThanOrEqual(200);
      expect(line.text, String(pad)).toBe(line.text.toWellFormed());
      expect(line.text.endsWith('…')).toBe(true);
    }
  });
});

describe('the reveal error belongs to one list of sources', () => {
  it('is shown only for the list it was raised on', () => {
    const a = sourcesKey(sourceLines([code('S1', 'src/a.ts')], true), 'p1');
    const b = sourcesKey(sourceLines([code('S1', 'src/b.ts')], true), 'p1');
    const sameFiles = sourcesKey(sourceLines([code('S9', 'src/a.ts', 3, 4)], true), 'p1');
    const otherProject = sourcesKey(sourceLines([code('S1', 'src/a.ts')], true), 'p2');
    const err = { key: a, message: 'File not found' };
    expect(shownError(err, a)).toBe('File not found');
    expect(shownError(err, sameFiles)).toBe('File not found');
    expect(shownError(err, b)).toBeNull();
    expect(shownError(err, otherProject)).toBeNull();
    expect(shownError(null, a)).toBeNull();
  });
});
