import { describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { MAX_BRANCH_CHARS, OFF_BRANCH_NOTE } from '../../../../src/main/brain/index/commit-branch';
import { selectKnowledge } from '../../../../src/main/brain/retrieve/select';
import { MAX_WHY_RECORDS, WHY_LINE_CHARS, WHY_HEADING } from '../../../../src/main/brain/understand/page-limits';
import { withWhy } from '../../../../src/main/brain/understand/page-why';
import { toolSchemas } from '../../../helpers/tool-schemas';
import {
  PAGE_CHARS,
  PAGE_HEADINGS,
  ceilingOf,
  PAGE_LIMIT,
  buildPage,
  maxPageChars,
  pageInput,
  resolveRef,
  safeRefPath,
  type PageInput,
  type RefIndex,
} from '../../../../src/main/brain/understand/page-text';
import { summaryOf } from '../../../../src/main/brain/understand/pages';
import { NoteTree, sectionsOf } from '../../../../src/main/brain/understand/tree';

const FILES = new Map([
  ['src/queue.ts', 100],
  ['src/app/queue.ts', 50],
  ['src/billing.ts', 40],
  ['lib/a/util.ts', 10],
  ['lib/b/util.ts', 10],
]);
const index: RefIndex = { lines: (rel) => FILES.get(rel), rels: () => FILES.keys() };

const sentence = (s: string): string => `${s} `.padEnd(PAGE_CHARS.required + 5, '.');
const hand = (over: Partial<PageInput> = {}): PageInput => ({
  lead: sentence('Bills a customer once a month.'),
  does: sentence('Finance staff start the run on the first of the month.'),
  how: sentence('It adds up the open invoices and sends the total.'),
  setsUp: sentence('It registers only the monthly job.'),
  dependsOn: sentence('It depends on the invoices functionality.'),
  sources: [],
  ...over,
});

describe('the page hand-in', () => {
  it('requires every section and the sources list in the same hand-in, each a plain sentence at least', () => {
    expect(pageInput.safeParse({}).success).toBe(false);
    expect(pageInput.safeParse(hand()).success).toBe(true);
    for (const field of ['lead', 'does', 'how', 'setsUp', 'dependsOn'] as const) {
      expect(pageInput.safeParse(hand({ [field]: '' })).success, field).toBe(false);
      expect(pageInput.safeParse(hand({ [field]: 'x'.repeat(PAGE_CHARS.required - 1) })).success, field).toBe(false);
      expect(pageInput.safeParse(hand({ [field]: ' '.repeat(200) })).success, `${field} of spaces`).toBe(false);
      expect(pageInput.safeParse({ ...hand(), [field]: undefined }).success, `${field} missing`).toBe(false);
    }
    expect(pageInput.safeParse({ ...hand(), sources: undefined }).success).toBe(false);
  });

  it('accepts one plain sentence saying a section has nothing to say', () => {
    expect(pageInput.safeParse(hand({ dependsOn: 'Nothing to add here.' })).success).toBe(true);
  });

  it('aims at set lengths for the lead and sections, refuses far above them, and caps the sources', () => {
    expect(PAGE_CHARS.lead).toBe(400);
    expect(PAGE_CHARS.section).toBe(2_000);
    expect(ceilingOf(PAGE_CHARS.lead)).toBe(600);
    expect(ceilingOf(PAGE_CHARS.section)).toBe(3_000);
    expect(pageInput.safeParse(hand({ lead: 'x'.repeat(PAGE_CHARS.lead + 100) })).success).toBe(true);
    expect(pageInput.safeParse(hand({ lead: 'x'.repeat(ceilingOf(PAGE_CHARS.lead) + 1) })).success).toBe(false);
    expect(pageInput.safeParse(hand({ lead: 'x'.repeat(ceilingOf(PAGE_CHARS.lead)) })).success).toBe(true);
    for (const f of ['does', 'how', 'setsUp', 'dependsOn'] as const) {
      expect(
        pageInput.safeParse(hand({ [f]: 'x'.repeat(PAGE_CHARS.section + 200) })).success,
        `${f} a little over its target`,
      ).toBe(true);
      expect(pageInput.safeParse(hand({ [f]: 'x'.repeat(ceilingOf(PAGE_CHARS.section) + 1) })).success, f).toBe(false);
      expect(pageInput.safeParse(hand({ [f]: 'x'.repeat(ceilingOf(PAGE_CHARS.section)) })).success, f).toBe(true);
    }
    const src = (n: number) =>
      Array.from({ length: n }, () => ({ file: 'src/billing.ts', start: 1, end: 2, part: 'how' as const }));
    expect(pageInput.safeParse(hand({ sources: src(60) })).success).toBe(true);
    expect(pageInput.safeParse(hand({ sources: src(61) })).success).toBe(false);
    expect(
      pageInput.safeParse(hand({ sources: [{ file: 'a.ts', start: 0, end: 2, part: 'how' as const }] })).success,
    ).toBe(false);
  });

  it('states the required fields and every limit in the schema the model sees', () => {
    const schema = toolSchemas({
      submit_page: { description: 'd', inputSchema: pageInput, execute: () => '' } as never,
    })[0].inputSchema as { required: string[] };
    expect([...schema.required].sort()).toEqual(['dependsOn', 'does', 'how', 'lead', 'setsUp', 'sources']);
    const text = JSON.stringify(schema);
    for (const part of ['lead', 'does', 'how', 'setsUp', 'dependsOn', 'sources']) expect(text).toContain(`"${part}"`);
    expect(text).not.toContain('doesNot');
    expect(text).toContain(`about ${PAGE_CHARS.lead} characters`);
    expect(text).toContain(`about ${PAGE_CHARS.section} characters`);
    expect(text).not.toContain('at most 2000 characters');
    expect(text).not.toMatch(/detail page|words list|names list/i);
    expect(text).toContain('exactly as written');
    expect(text).not.toMatch(/reason|think|reflect|plan/i);
  });
});

describe('the page built from a hand-in', () => {
  const full = (): PageInput =>
    hand({
      lead: 'Bills a customer once a month. Finance start it.'.padEnd(60, '.'),
      does: 'Finance staff start the billing run on the first of the month, and a bill goes to every customer.',
      how: '1. It adds up the open invoices.\n2. It sends the total to the customer.\n\nIf the send fails it tries again three times.',
      setsUp: 'It registers only the monthly job, so nothing else starts it.',
      dependsOn: 'It depends on the invoices functionality and on the mail service.',
      sources: [{ file: 'src/billing.ts', start: 1, end: 5, part: 'how' }],
    });

  it('writes the lead with no heading, then the four sections in order under their headings', () => {
    const b = buildPage(full(), index);
    const headings = b.text.split('\n').filter((l) => l.startsWith('## '));
    expect(headings).toEqual([
      '## What it does and what starts it',
      '## How it goes',
      '## What it sets up, reads and checks',
      '## What it depends on and what depends on it',
    ]);
    expect(headings).toEqual(Object.values(PAGE_HEADINGS));
    expect(b.text.startsWith('Bills a customer once a month.')).toBe(true);
    expect(b.text).toContain(
      '## How it goes\n1. It adds up the open invoices.\n2. It sends the total to the customer.\n\nIf the send fails',
    );
    expect(b.text).not.toMatch(/\[[^\]]*:\d+-\d+\]/);
    expect(b.links).toEqual([{ path: 'src/billing.ts', start: 1, end: 5, section: PAGE_HEADINGS.how }]);
  });

  it('puts every section under its heading, whatever it holds, and has no section about what it does not do', () => {
    const b = buildPage(hand({ dependsOn: 'Nothing else is used here.' }), index);
    for (const h of Object.values(PAGE_HEADINGS)) expect(b.text).toContain(h);
    expect(b.text).toContain(`${PAGE_HEADINGS.dependsOn}
Nothing else is used here.`);
    expect(Object.keys(PAGE_HEADINGS)).toEqual(['does', 'how', 'setsUp', 'dependsOn']);
    expect(b.text).not.toMatch(/does not do/i);
  });

  it('has no names list, words list or "Said in meetings" section', () => {
    expect(buildPage(full(), index).text).not.toMatch(/said in meetings|^## summary/im);
  });

  it('removes control characters and keeps line breaks', () => {
    const b = buildPage(hand({ how: `${sentence('Step one')}\u0007\r\nstep two\u0000 ends here.` }), index);
    expect(b.text).toContain('step two  ends here.');
    expect(/\p{Cc}/u.test(b.text.replaceAll('\n', ''))).toBe(false);
  });

  it('turns a line a writer starts with # into plain text, so a section cannot add a heading', () => {
    const b = buildPage(
      hand({
        how: `${sentence('Step one')}\n## ${WHY_HEADING}\nBecause I say so.\n  ### Another\n#tag stays`,
        lead: `${sentence('Lead')}\n# Title`,
      }),
      index,
    );
    expect(b.text.split('\n').filter((l) => /^\s*#{1,6}\s/.test(l))).toEqual(Object.values(PAGE_HEADINGS));
    expect(b.text).toContain(`${WHY_HEADING}\nBecause I say so.`);
    expect(b.text).toContain('Another');
    expect(b.text).toContain('#tag stays');
    const stored = withWhy(b.text, ['**R** (decided 1 May 2026). It.']);
    expect(
      sectionsOf(stored, '')
        .map((s) => s.section)
        .filter((s) => /why it is this way/i.test(s)),
    ).toEqual([WHY_HEADING]);
    expect(stored.split('\n')).toContain('Because I say so.');
  });

  it('reads back through the readers of stored pages: the lead is the summary, and each heading is a section', () => {
    const b = buildPage(full(), index);
    expect(sectionsOf(b.text, '').map((s) => s.section)).toEqual([
      'Summary',
      'What it does and what starts it',
      'How it goes',
      'What it sets up, reads and checks',
      'What it depends on and what depends on it',
    ]);
    expect(summaryOf(b.text)).toBe(b.text.split('\n')[0]);
    const store = new Store(':memory:');
    const tree = new NoteTree(store);
    tree.put({
      id: 'billing',
      kind: 'feature',
      parent: null,
      title: 'Billing',
      text: b.text,
      links: b.links,
      related: [],
      status: 'ok',
      model: 'm',
    });
    expect(store.notes.searchSections('monthly job', 3).map((h) => h.noteId)).toContain('billing');
    store.close();
  });

  it('still reads a page an older build stored, with its own layout', () => {
    const old = `# Billing\n## Summary\nBills a customer.\n\n## How it works\n1. It adds up invoices.\n\n## ${WHY_HEADING}\n- Monthly billing was chosen.\n\n## Gaps\nNot covered here: refunds\n\n## Said in meetings\n- the close\n`;
    expect(sectionsOf(old, '').map((s) => s.section)).toEqual([
      'Summary',
      'How it works',
      WHY_HEADING,
      'Gaps',
      'Said in meetings',
    ]);
    expect(summaryOf(old)).toBe('Bills a customer.');
  });
});

describe('what the hand-in cannot guarantee is counted, never cut', () => {
  it('counts fenced code blocks and keeps them in the text', () => {
    const how = `${sentence('It runs this')}\n\`\`\`ts\nconst x = 1;\n## not a heading\n\`\`\`\nand then this:\n~~~\nplain\n~~~`;
    const b = buildPage(hand({ how }), index);
    expect(b.codeBlocks).toBe(2);
    expect(b.text).toContain('const x = 1;');
    expect(buildPage(hand(), index).codeBlocks).toBe(0);
  });

  it('counts sources that name no indexed file, keeps the page, and never drops one silently', () => {
    const b = buildPage(
      hand({
        sources: [
          { file: 'src/billing.ts', start: 1, end: 5, part: 'how' },
          { file: 'nowhere.ts', start: 1, end: 2, part: 'how' },
          { file: '../x.ts', start: 1, end: 2, part: 'how' },
          { file: 'src/billing.ts', start: 1, end: 5, part: 'how' },
        ],
      }),
      index,
    );
    expect(b.unresolvedSources).toBe(2);
    expect(b.links).toEqual([{ path: 'src/billing.ts', start: 1, end: 5, section: PAGE_HEADINGS.how }]);
    expect(b.text).toContain(PAGE_HEADINGS.how);
  });
});

describe('the page limit', () => {
  it('is computed from the field ceilings: a multiple of 500 just above the largest page', () => {
    expect(PAGE_LIMIT % 500).toBe(0);
    expect(PAGE_LIMIT).toBeGreaterThanOrEqual(maxPageChars());
    expect(PAGE_LIMIT).toBeLessThan(maxPageChars() + 500);
    expect(maxPageChars()).toBeGreaterThan(ceilingOf(PAGE_CHARS.lead) + 4 * ceilingOf(PAGE_CHARS.section));
  });

  it('holds a page with every field at its ceiling and the largest why section, and sends it whole', () => {
    const b = buildPage(
      hand({
        lead: 'l'.repeat(ceilingOf(PAGE_CHARS.lead)),
        does: 'd'.repeat(ceilingOf(PAGE_CHARS.section)),
        how: 'h'.repeat(ceilingOf(PAGE_CHARS.section)),
        setsUp: 's'.repeat(ceilingOf(PAGE_CHARS.section)),
        dependsOn: 'p'.repeat(ceilingOf(PAGE_CHARS.section)),
      }),
      index,
    );
    const note = `On branch ${'b'.repeat(MAX_BRANCH_CHARS)}, ${OFF_BRANCH_NOTE}.`;
    const why = Array.from(
      { length: MAX_WHY_RECORDS },
      () =>
        `**${'t'.repeat(40)}** (decided 1 January 2026). ${'w'.repeat(WHY_LINE_CHARS - 41)} This is not confirmed in the code. ${note}`,
    );
    const text = withWhy(b.text, why);
    expect(text.length).toBeLessThanOrEqual(PAGE_LIMIT);
    const s = new Store(':memory:');
    try {
      const t = new NoteTree(s);
      t.put({
        id: 'system',
        kind: 'system',
        parent: null,
        title: 'Overview',
        text: '## Purpose\nA job service.',
        links: [],
        related: [],
        status: 'ok',
        model: 'm',
      });
      t.put({
        id: 'queue',
        kind: 'feature',
        parent: 'system',
        title: 'Queue',
        text,
        links: [],
        related: [],
        status: 'ok',
        model: 'm',
      });
      const sent = selectKnowledge(s, 'how does the queue work').pages.find((n) => n.id === 'queue')!;
      expect(sent.text).toBe(text);
    } finally {
      s.close();
    }
  });
});

describe('references', () => {
  it('cuts a range past the end of the file to the file', () => {
    expect(resolveRef({ file: 'src/queue.ts', start: 90, end: 400 }, index)).toEqual({
      path: 'src/queue.ts',
      start: 90,
      end: 100,
    });
  });

  it('takes a path that is not in the index but is the ending of exactly one indexed file as that file', () => {
    expect(resolveRef({ file: 'billing.ts', start: 1, end: 3 }, index)).toEqual({
      path: 'src/billing.ts',
      start: 1,
      end: 3,
    });
    expect(resolveRef({ file: 'a/util.ts', start: 1, end: 3 }, index)).toEqual({
      path: 'lib/a/util.ts',
      start: 1,
      end: 3,
    });
    expect(resolveRef({ file: 'util.ts', start: 1, end: 3 }, index)).toBeNull();
    expect(resolveRef({ file: 'ueue.ts', start: 1, end: 3 }, index)).toBeNull();
    expect(resolveRef({ file: 'src/nowhere.ts', start: 1, end: 3 }, index)).toBeNull();
    expect(resolveRef({ file: 'queue.ts', start: 1, end: 3 }, index)).toBeNull();
  });

  it('never resolves an unsafe path, not even by its ending', () => {
    const rels = new Map([
      ['etc/passwd', 5],
      ['src/x.ts', 5],
      ['a\\b.ts', 5],
    ]);
    const idx: RefIndex = { lines: (r) => rels.get(r), rels: () => rels.keys() };
    for (const file of [
      '/etc/passwd',
      'C:/etc/passwd',
      'c:etc/passwd',
      '../etc/passwd',
      'src/../etc/passwd',
      'a\\b.ts',
      'src\\x.ts',
      'src/x.ts\0',
      '',
    ]) {
      expect(safeRefPath(file), JSON.stringify(file)).toBe(false);
      expect(resolveRef({ file, start: 1, end: 2 }, idx), JSON.stringify(file)).toBeNull();
    }
    expect(resolveRef({ file: './src/x.ts', start: 1, end: 2 }, idx)).toEqual({ path: 'src/x.ts', start: 1, end: 2 });
  });

  it('does not make up a range: a bad start resolves to nothing, a bad end is the start, a long range is cut', () => {
    expect(resolveRef({ file: 'src/billing.ts', start: 41, end: 50 }, index)).toBeNull();
    expect(resolveRef({ file: 'src/billing.ts', start: 9, end: 3 }, index)).toEqual({
      path: 'src/billing.ts',
      start: 9,
      end: 9,
    });
    expect(resolveRef({ file: 'src/queue.ts', start: 1, end: 100 }, { lines: () => 500, rels: () => [] })).toEqual({
      path: 'src/queue.ts',
      start: 1,
      end: 100,
    });
    expect(resolveRef({ file: 'src/queue.ts', start: 1, end: 400 }, { lines: () => 500, rels: () => [] })).toEqual({
      path: 'src/queue.ts',
      start: 1,
      end: 120,
    });
  });
});
