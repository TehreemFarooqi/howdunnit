import { describe, expect, it } from 'vitest';
import { readRefreshReply } from '../../../../src/main/brain/understand/guide/refresh-reply';
import { REGEX_BACKTRACK_CEILING_MS } from '../../../helpers/regex-ceiling';

// The reply that writes single paragraphs again is model text about untrusted files.

const read = (reply: string, cutShort = false, asked = [1, 2, 3]) => readRefreshReply(reply, new Set(asked), cutShort);

describe('reading the reply that writes paragraphs again', () => {
  it('takes the verdict from the header line, for the numbers that were asked and no other', () => {
    const r = read('Here you are.\n=== 1 new\nA new one, and whole.\n=== 2 same\n=== 3 drop\n=== 9 new\nNot asked.');
    expect([...r.answers]).toEqual([
      [1, { kind: 'new', text: 'A new one, and whole.' }],
      [2, { kind: 'same' }],
      [3, { kind: 'drop' }],
    ]);
  });

  it.each([
    ['an indented line', 'The log opens so:\n    === RUN TestX\nand ends so.'],
    ['a line in a code block', 'The log opens so:\n```\n=== RUN TestX\n```\nand ends so.'],
    ['a line in a tilde block', 'The log opens so:\n~~~\n=== RUN TestX\n~~~\nand ends so.'],
  ])('keeps %s that only looks like a header in its paragraph', (_, said) => {
    expect([...read(`=== 1 new\n${said}\n=== 2 same`).answers]).toEqual([
      [1, { kind: 'new', text: said }],
      [2, { kind: 'same' }],
    ]);
  });

  it('reads nothing under "same" and "drop"', () => {
    const r = read('=== 1 same\nIt still holds, as the code shows.\n=== 2 Drop.\nThe code is gone.\n=== 3 SAME');
    expect([...r.answers]).toEqual([
      [1, { kind: 'same' }],
      [2, { kind: 'drop' }],
      [3, { kind: 'same' }],
    ]);
  });

  it.each(['`drop()` removes a queued job before it is sent.', 'Refunds are manual.', 'same as before', 'See above.'])(
    'takes "%s" under "new" for the paragraph, whatever its first words are',
    (said) => {
      expect(read(`=== 1 new\n${said}`).answers.get(1)).toEqual({ kind: 'new', text: said });
    },
  );

  it.each(['same', '**Same.**', '`drop`', 'DROP!', '"same",', '\n\nsame\n'])(
    'takes %j alone under a number with no verdict as that verdict',
    (said) => {
      expect(read(`=== 1\n${said}`).answers.get(1)).toEqual({
        kind: said.toLowerCase().includes('drop') ? 'drop' : 'same',
      });
    },
  );

  it.each([
    'Unchanged.',
    'No change needed.',
    'Same - it holds',
    'same\n\nIt still holds.',
    '`drop()` removes a queued job before it is sent.',
  ])('takes no answer from anything else under a number with no verdict: %j', (said) => {
    expect([...read(`=== 1\n${said}`).answers]).toEqual([]);
  });

  it.each(['same', '**Same.**', 'Drop', '`drop`'])('takes no paragraph %j from under "new"', (said) => {
    expect([...read(`=== 1 new\n${said}`).answers]).toEqual([]);
  });

  it.each([
    '**=== 1 same**',
    '## === 1 same',
    '  === 1 same',
    '* === 1 same *',
    '**=== 1** same',
    '=== 1: same',
    '=== 1. same',
    '=== 1 same.',
  ])('reads the header written as %j', (header) => {
    expect([...read(header).answers]).toEqual([[1, { kind: 'same' }]]);
  });

  it('reads the headers of additions and of new parts with marks around them', () => {
    const r = read('## === add to: Billing\nMore.\n**=== nothing to add**');
    expect(r.additions).toEqual([{ part: 'Billing', text: 'More.' }]);
    expect(r.nothing).toBe(true);
  });

  it.each(['```', '```text', '~~~'])('leaves out a closing code fence that no %j opened', (open) => {
    const close = open.slice(0, 3);
    const r = read(`${open}\n=== 1 new\nA new one.\n=== 2\nsame\n${close}`);
    expect([...r.answers]).toEqual([
      [1, { kind: 'new', text: 'A new one.' }],
      [2, { kind: 'same' }],
    ]);
    expect(read(`=== 1 new\nA new one.\n${close}\n\n=== 2 same`).answers.get(1)).toEqual({
      kind: 'new',
      text: 'A new one.',
    });
  });

  it('keeps a code block that stands whole in a paragraph', () => {
    const said = 'Run it like this:\n```\nmake run\n```';
    expect(read(`=== 1 new\n${said}`).answers.get(1)).toEqual({ kind: 'new', text: said });
  });

  it('answers nothing for "new" with nothing under it', () => {
    expect([...read('=== 1 new\n\n=== 2 new').answers]).toEqual([]);
  });

  it('ends a block at a line that begins like a header it does not know, and answers nothing for it', () => {
    const r = read(
      '=== 1 new\nA new one, and whole.\n=== notes\nNot part of it.\n=== 2 (changed)\nNor this.\n=== 3 same',
    );
    expect([...r.answers]).toEqual([
      [1, { kind: 'new', text: 'A new one, and whole.' }],
      [3, { kind: 'same' }],
    ]);
  });

  it('answers nothing for a number with nothing under it, and keeps the first of two answers', () => {
    expect([...read('=== 1\n\n=== 2 new\nThe first of the two.\n=== 2 new\nThe second of the two.').answers]).toEqual([
      [2, { kind: 'new', text: 'The first of the two.' }],
    ]);
  });

  it('leaves out the last block of a reply that was cut short', () => {
    expect([...read('=== 1 new\nThis one is all there.\n=== 2 new\nHalf of a sen', true).answers.keys()]).toEqual([1]);
  });

  it('takes what is added to a part, a new part with its entry, and that there is nothing to add', () => {
    const r = read(
      '=== add to: Billing\nMore.\n=== new part: Refunds\nPeople say: money back\nFiles: src/r.py\n\nRefunds start.\n=== nothing to add',
    );
    expect(r.additions).toEqual([{ part: 'Billing', text: 'More.' }]);
    expect(r.parts).toEqual([
      { title: 'Refunds', fields: 'People say: money back\nFiles: src/r.py', text: 'Refunds start.' },
    ]);
    expect(r.nothing).toBe(true);
  });

  it('holds a bounded number of new things, with short names, however many the reply has', () => {
    const many = Array.from(
      { length: 500 },
      (_, i) => `=== add to: ${'x'.repeat(5_000)}${i}\nText.\n=== new part: P${i}\nFiles: a\n\nText.`,
    ).join('\n');
    const r = read(many);
    expect(r.additions).toHaveLength(20);
    expect(r.parts).toHaveLength(20);
    expect(r.additions[0].part).toHaveLength(80);
  });

  it('reads no further than two thousand blocks', () => {
    const reply = `${'=== 2\nsame\n'.repeat(2_000)}=== 1\nToo late.`;
    expect([...read(reply).answers.keys()]).toEqual([2]);
  });

  it.each([
    ['lines that start like a header', '=== '.repeat(100_000)],
    ['a header of many blanks', `===${' '.repeat(200_000)}x`],
    ['very many lines', '=== 1\n'.repeat(30_000)],
    ['a long block of marks under a number', `=== 1\n${'*'.repeat(200_000)}`],
    ['a long run of marks and blanks in a header', `${'*'.repeat(100_000)}===${' *'.repeat(100_000)}x`],
    // As long as the reader is given: two runs of stars side by side would be cut every way.
    ['a number with stars up to the longest reply', `=== 1${'*'.repeat(199_994)}x`],
    ['a very long block of fences', `=== 1 new\n${'```\n'.repeat(50_000)}`],
  ])('is done in time with %s', (_, reply) => {
    const before = performance.now();
    read(reply);
    expect(performance.now() - before).toBeLessThan(REGEX_BACKTRACK_CEILING_MS);
  });
});
