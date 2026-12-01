import { describe, expect, it } from 'vitest';
import { finalizeAnswer, parseNotFound, resolveLabels, visibleText } from '../../../../src/main/brain/answer/contract';
import type { Evidence } from '../../../../src/main/brain/retrieve/evidence';

const Q = 'where is the queue?';
const evidence: Evidence = {
  documents: [],
  references: {
    S1: { kind: 'code', blockId: 'S1', path: 'src/queue.ts', startLine: 1, endLine: 13, date: '2026-10-01' },
    S2: { kind: 'history', blockId: 'S2', sessionId: 's1', title: 'T', date: '2026-10-01', excerpt: 'e' },
  },
  totalChars: 0,
};

describe('parseNotFound', () => {
  it('reads the question the model understood', () => {
    expect(parseNotFound('NOT_FOUND: where is the cache?', Q)).toBe('where is the cache?');
    expect(parseNotFound('  NOT_FOUND:where is x', Q)).toBe('where is x');
    expect(parseNotFound('NOT_FOUND', Q)).toBe(Q);
    expect(parseNotFound('NOT_FOUND:\n', Q)).toBe(Q);
  });
  it('recognises NOT_FOUND in any case and with bold or code formatting, on the first non-empty line', () => {
    expect(parseNotFound('not_found: where is x', Q)).toBe('where is x');
    expect(parseNotFound('**NOT_FOUND:** where is x', Q)).toBe('where is x');
    expect(parseNotFound('**NOT_FOUND**: where is x', Q)).toBe('where is x');
    expect(parseNotFound('`NOT_FOUND`', Q)).toBe(Q);
    expect(parseNotFound('\n\n  NOT_FOUND: where is x', Q)).toBe('where is x');
  });
  it('treats a SKIP in any form as not found, because typed questions never skip', () => {
    for (const raw of [
      'SKIP',
      ' SKIP \n',
      'SKIP.',
      'skip',
      '**SKIP**',
      '`SKIP`',
      'SKIP\nBecause it is off topic.',
      '\nSkip!',
    ]) {
      expect(parseNotFound(raw, Q), raw).toBe(Q);
    }
  });
  it('is not fooled by text that merely mentions it', () => {
    for (const raw of [
      'The answer is NOT_FOUND: no',
      'NOT_FOUNDER is a name',
      'NOT_FOUND-ish',
      "NOT_FOUND is not what I'd say, it is in [S1]",
      'Skipping is fine',
      'SKIPPED rows are logged',
      'claimJobs lives in src/queue.ts',
      'First line\nNOT_FOUND: x',
      'First line\nSKIP',
    ]) {
      expect(parseNotFound(raw, Q), raw).toBeNull();
    }
  });
  it('caps a very long restatement', () => {
    expect(parseNotFound(`NOT_FOUND: ${'q'.repeat(1000)}`, Q)!.length).toBe(300);
  });
});

describe('resolveLabels', () => {
  const supplied = new Set(['S1', 'S2']);
  it('removes every label, supplied or not, and lists the supplied ones in order of appearance', () => {
    const r = resolveLabels('It is in the queue [S1] and also [S99], see [S2] [S1].', supplied);
    expect(r.ids).toEqual(['S1', 'S2']);
    expect(r.text).toBe('It is in the queue and also, see.');
  });
  it('ignores things that only look like labels', () => {
    const r = resolveLabels('[s1] [S] [S1a] S2', supplied);
    expect(r.ids).toEqual([]);
    expect(r.text).toBe('[s1] [S] [S1a] S2');
  });
  it('never creates a reference from a malformed label', () => {
    for (const t of ['[S01]', '[S1 ]', '［S1］', '[[S1]]', '[ S1]']) {
      expect(resolveLabels(t, supplied).ids, t).toEqual([]);
    }
    expect(resolveLabels('[[S1]]', supplied).text).toBe('[[S1]]');
  });
  it('leaves everything that is not next to a removed label byte for byte', () => {
    const t = 'a ? b : c\n    - indented  bullet\n\tcode  with   gaps ;\n';
    expect(resolveLabels(t, supplied).text).toBe(t);
    expect(resolveLabels(`${t}x [S99]`, supplied).text).toBe(`${t}x`);
  });
  it('removes the label and the one space before it, so punctuation closes up only there', () => {
    expect(resolveLabels('text [S99].', supplied).text).toBe('text.');
    expect(resolveLabels('text [S99], more', supplied).text).toBe('text, more');
    expect(resolveLabels('text [S1].', supplied).text).toBe('text.');
    expect(resolveLabels('text [S99]\nnext', supplied).text).toBe('text\nnext');
  });
  it('a removed label at the start of a line takes the space after it, so no line starts with a stray space', () => {
    expect(resolveLabels('[S99] The answer', supplied).text).toBe('The answer');
    expect(resolveLabels('First line\n[S99] Second line', supplied).text).toBe('First line\nSecond line');
    expect(resolveLabels('[S99] [S98] two in a row', supplied).text).toBe('two in a row');
    expect(resolveLabels('[S99]\nnext', supplied).text).toBe('\nnext');
  });
  it('a supplied label at the start of a line goes too, and is still listed', () => {
    const r = resolveLabels('[S1] kept\n[S2] also kept', supplied);
    expect(r.text).toBe('kept\nalso kept');
    expect(r.ids).toEqual(['S1', 'S2']);
  });
  it('resolves and removes a label inside a code fence like any other', () => {
    const r = resolveLabels('```\nx[S1]\n```', supplied);
    expect(r.ids).toEqual(['S1']);
    expect(r.text).toBe('```\nx\n```');
  });
  it('leaves brackets that are not labels alone, and leaves no doubled space', () => {
    for (const t of ['see [1] and [see below]', 'a [[S1]] b', 'list[0] is [S]'])
      expect(resolveLabels(t, supplied).text, t).toBe(t);
    expect(resolveLabels('one [S1] two [S2] three [S1].', supplied).text).toBe('one two three.');
    expect(resolveLabels('a [S1] [S2], b', supplied).text).toBe('a, b');
  });
});

describe('labels written together', () => {
  const supplied = new Set(['S1', 'S2']);
  it('accepts [S1, S2], [S1,S2], [S1; S2] and [S1;S2]: every id is collected and the bracket goes with the space before it', () => {
    for (const label of ['[S1, S2]', '[S1,S2]', '[S1; S2]', '[S1;S2]']) {
      const r = resolveLabels(`It is here ${label}. Next`, supplied);
      expect(r.text, label).toBe('It is here. Next');
      expect(r.ids, label).toEqual(['S1', 'S2']);
    }
    expect(resolveLabels('a [S2, S9, S1] b', supplied)).toEqual({ text: 'a b', ids: ['S2', 'S1'] });
  });
  it('leaves things that are not labels as text', () => {
    for (const t of [
      'a [[S1]] b',
      'a [1] b',
      'a [S] b',
      'a [S1 and S2] b',
      'list[0] is [S]',
      'a [S1,] b',
      'a [S1, 2] b',
      'a [S1 , S2] b',
    ]) {
      expect(resolveLabels(t, supplied), t).toEqual({ text: t, ids: [] });
    }
  });
  it('finalizeAnswer collects the ids of a grouped label and shows no bracket', () => {
    const r = finalizeAnswer({ raw: 'Answer [S1, S2].', question: Q, citedIds: [], evidence, nativeCitations: false });
    expect(r.text).toBe('Answer.');
    expect(r.references.map((x) => x.blockId)).toEqual(['S1', 'S2']);
  });
});

describe('visibleText, the part of a streamed answer that can be shown', () => {
  const stream = (chunks: string[]): string[] => {
    let raw = '';
    let shown = '';
    const out: string[] = [];
    for (const c of chunks) {
      raw += c;
      const v = visibleText(raw);
      expect(v.startsWith(shown), `${JSON.stringify(chunks)} at ${c}`).toBe(true);
      out.push(v.slice(shown.length));
      shown = v;
    }
    return out;
  };
  it('never shows a label, even one split across deltas', () => {
    for (const chunks of [
      ['It is here [S', '12]', '. Next'],
      ['It is here [', 'S12', ']', '.'],
      ['It is here', ' [S1', '] and more'],
      ['a [S1]', '[S2] b'],
      ['[S1', '] start'],
    ]) {
      const shown = stream(chunks).join('');
      expect(shown, JSON.stringify(chunks)).not.toMatch(/\[S\d/);
      expect(shown, JSON.stringify(chunks)).toBe(resolveLabels(chunks.join(''), new Set()).text);
    }
  });
  it('holds back only a possible label and the space before it', () => {
    expect(visibleText('It is here [S')).toBe('It is here');
    expect(visibleText('It is here [')).toBe('It is here');
    expect(visibleText('It is here [S12]')).toBe('It is here');
    expect(visibleText('It is here, ok')).toBe('It is here, ok');
  });
  it('leaves a bracket that cannot be a label alone as soon as it is known', () => {
    expect(visibleText('see [1]')).toBe('see [1]');
    expect(visibleText('see [see below] now')).toBe('see [see below] now');
    expect(visibleText('a [[S1]] b')).toBe('a [[S1]] b');
    expect(stream(['a [[S1]', '] b']).join('')).toBe('a [[S1]] b');
  });
  it('shows the rest once the text ends in something else, so nothing is lost', () => {
    expect(stream(['a [S', 'x']).join('')).toBe('a [Sx');
  });
  it('holds a trailing space back with a label that follows, so what was sent stays a prefix', () => {
    expect(stream(['a ', '[S1]', '.'])).toEqual(['a', '', '.']);
    expect(stream(['a ', '[S1] b'])).toEqual(['a', ' b']);
    expect(stream(['a', ' ', '[S', '1]', ' b'])).toEqual(['a', '', '', '', ' b']);
    expect(stream(['a  ', 'b'])).toEqual(['a', '  b']);
  });
  it('holds a grouped label back while it is being written', () => {
    expect(stream(['x [S1,', ' S2] y'])).toEqual(['x', ' y']);
    expect(stream(['x [S1;', 'S2', '] y'])).toEqual(['x', '', ' y']);
    expect(stream(['x [S1, S', '2]', '.']).join('')).toBe('x.');
    expect(visibleText('x [S1, S2')).toBe('x');
    expect(visibleText('x [S1,')).toBe('x');
  });
  it('shows a group that turns out to be text once it is known', () => {
    expect(stream(['x [S1 and ', 'S2] y']).join('')).toBe('x [S1 and S2] y');
    expect(stream(['x [S1, ', '2] y']).join('')).toBe('x [S1, 2] y');
  });
  it('property: over random splittings, what was sent is always a prefix of the final text and nothing is missing', () => {
    const texts = [
      'It is here [S1]. Then a [S2, S1] and list[0] is [S] or [1] or [[S1]] and [S1 and S2]; more  text [S1;S2] end ',
      '  [S1] start\n[S2] line two \t [S1,S2]\ta b ',
      'x [S1, S2] [S1] [S2]  [S1; S2]. y',
    ];
    let seed = 12345;
    const rnd = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    for (let round = 0; round < 400; round++) {
      const text = texts[round % texts.length];
      const chunks: string[] = [];
      for (let i = 0; i < text.length;) {
        const n = 1 + rnd(round % 3 === 0 ? 2 : 7);
        chunks.push(text.slice(i, i + n));
        i += n;
      }
      const final = resolveLabels(text, new Set<string>()).text;
      let raw = '';
      let sent = '';
      for (const c of chunks) {
        raw += c;
        const v = visibleText(raw);
        expect(v.startsWith(sent), JSON.stringify(chunks)).toBe(true);
        sent = v;
        expect(final.startsWith(sent), JSON.stringify(chunks)).toBe(true);
      }
      expect(final.slice(sent.length).trim(), JSON.stringify(chunks)).toBe('');
    }
  });
});
describe('finalizeAnswer', () => {
  const fin = (raw: string, citedIds: string[], nativeCitations: boolean) =>
    finalizeAnswer({ raw, question: Q, citedIds, evidence, nativeCitations });

  it('returns the not-found state with no references', () => {
    expect(fin('NOT_FOUND: x', ['S1'], true)).toEqual({ text: '', notFound: 'x', references: [] });
  });
  it('turns an empty answer, or one that is only labels, into not found', () => {
    for (const raw of ['', '  \n ', '[S1]', ' [S1] [S2] \n', '[S99]']) {
      for (const native of [true, false]) {
        expect(fin(raw, ['S1'], native), `${raw} ${native}`).toEqual({ text: '', notFound: Q, references: [] });
      }
    }
  });
  it('removes a label inside a NOT_FOUND line before the understood question is shown', () => {
    expect(fin('NOT_FOUND: where is the cache [S1]?', [], false)).toEqual({
      text: '',
      notFound: 'where is the cache?',
      references: [],
    });
    expect(fin('NOT_FOUND: where is the cache [S1, S2]', [], true).notFound).toBe('where is the cache');
    expect(parseNotFound('NOT_FOUND: [S1] where is x', Q)).toBe('where is x');
    expect(parseNotFound('NOT_FOUND: [S1]', Q)).toBe(Q);
  });
  it('turns a SKIP into not found with the question', () => {
    expect(fin('**SKIP**', [], false)).toEqual({ text: '', notFound: Q, references: [] });
  });
  it('labelled mode: references come from labels in text order, once each', () => {
    const r = fin('Answer [S2].\n- point [S1] [S2]', [], false);
    expect(r.references.map((x) => x.blockId)).toEqual(['S2', 'S1']);
    expect(r.text).toBe('Answer.\n- point');
    expect(r.notFound).toBeNull();
  });
  it('native mode: only provider-reported ids count, in citation order; labels in the text are stripped but ignored', () => {
    const r = fin('Answer [S1] and more [S2].', ['S2', 'S2'], true);
    expect(r.references.map((x) => x.blockId)).toEqual(['S2']);
    expect(r.text).toBe('Answer and more.');
  });
  it('native mode: citation order wins over text order', () => {
    const r = fin('first [S1] then [S2]', ['S2', 'S1'], true);
    expect(r.references.map((x) => x.blockId)).toEqual(['S2', 'S1']);
  });
  it('drops ids the app never supplied, including prototype keys', () => {
    const ids = ['S9', '__proto__', 'constructor', 'toString'];
    const r = fin('Answer [S9]', ids, true);
    expect(r.references).toEqual([]);
    expect(r.text).toBe('Answer');
    expect(fin('Answer [S9]', ids, false).references).toEqual([]);
  });
});
