import { describe, expect, it } from 'vitest';
import { readOpening } from '../../../../../src/main/brain/understand/guide/opening';

const part = (title: string, files: string, says = 'how does it go; what is it') =>
  `### ${title}\nPeople say: ${says}\nIn the code: \`Alpha\`, \`Beta\`\nFiles: ${files}\n`;

const reply = (parts: string) =>
  `# The whole system\n\nIt sorts parcels.\n\nThen it ships them.\n\n# The parts\n\n${parts}`;

const held = (p: string) => (['src/a.py', 'src/b.py'].includes(p) ? p : undefined);

describe('reading the opening of the guide', () => {
  it('gives the parts with what people say, the names and the files the index holds', () => {
    const o = readOpening(
      reply(
        `${part('Sorting the parcels', 'src/a.py, `src/gone.py`, src/b.py (main)')}\n${part('Shipping', 'src/b.py')}`,
      ),
      held,
    );
    expect(o.parts).toEqual([
      {
        id: 'sorting-the-parcels',
        title: 'Sorting the parcels',
        says: ['how does it go', 'what is it'],
        inCode: ['Alpha', 'Beta'],
        files: ['src/a.py', 'src/b.py'],
      },
      {
        id: 'shipping',
        title: 'Shipping',
        says: ['how does it go', 'what is it'],
        inCode: ['Alpha', 'Beta'],
        files: ['src/b.py'],
      },
    ]);
    expect(o.whole).toBe('It sorts parcels.\n\nThen it ships them.');
  });

  it('gives each part an id of its own that no other note has', () => {
    const titles = ['Settings', 'System', 'Ship it', 'Ship it!', 'ship it', '送る'];
    const o = readOpening(reply(titles.map((t) => part(t, 'src/a.py')).join('\n')), held);
    const ids = o.parts.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain('settings');
    expect(ids).not.toContain('system');
    for (const id of ids) expect(id).toMatch(/^[a-z0-9][a-z0-9-]{0,39}$/);
    // The same title said twice is one part.
    expect(o.parts.filter((p) => p.title === 'Ship it')).toHaveLength(1);
  });

  it('gives a title without Latin letters an id of its own, whatever the order of the parts', () => {
    const titles = ['Данные', 'Отчёты', 'API отчёты', 'API данные'];
    const read = (order: string[]) =>
      new Map(
        readOpening(reply(order.map((t) => part(t, 'src/a.py')).join('\n')), held).parts.map((p) => [p.title, p.id]),
      );
    const first = read(titles);
    const swapped = read([...titles].reverse());
    for (const t of titles) expect(swapped.get(t)).toBe(first.get(t));
    expect(new Set(first.values()).size).toBe(titles.length);
    for (const id of first.values()) expect(id).toMatch(/^[a-z0-9][a-z0-9-]{0,39}$/);
  });

  it('takes titles and what people say as plain single lines', () => {
    const o = readOpening(reply(part('**Sorting\u0007\u001b parcels**', 'src/a.py', 'a\u0000b;\tc  d')), held);
    expect(o.parts[0].title).toBe('**Sorting parcels**');
    expect(o.parts[0].says).toEqual(['a b', 'c d']);
  });

  it('takes two titles that differ only in marks or case as one part', () => {
    const o = readOpening(reply(['Ship it', '**Ship it.**'].map((t) => part(t, 'src/a.py')).join('\n')), held);
    expect(o.parts).toHaveLength(1);
  });

  it('reads a reply built to be large in bounded work', () => {
    const many = Array.from({ length: 5000 }, (_, i) => part(`Part ${i}`, `${'src/a.py, '.repeat(20)}`)).join('');
    const t0 = performance.now();
    const o = readOpening(reply(many + `### Long\nPeople say: ${';x'.repeat(2_000_000)}\n`), held);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(o.parts.length).toBeLessThanOrEqual(80);
    for (const p of o.parts) expect(p.says.length).toBeLessThanOrEqual(8);
  });

  it('finds no parts in a reply without the parts heading', () => {
    expect(readOpening('# The whole system\n\nText.', held).parts).toEqual([]);
  });
});
