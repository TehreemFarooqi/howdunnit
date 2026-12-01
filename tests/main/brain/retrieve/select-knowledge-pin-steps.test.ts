import { beforeEach, describe, expect, it } from 'vitest';
import { SECTION_BUDGET_CHARS, selectKnowledge, type SelectContext } from '../../../../src/main/brain/retrieve/select';
import { sectionKey } from '../../../../src/main/brain/retrieve/semantic';
import { sent, stepsNotes, overBudgetNotes } from '../../../helpers/select-notes';

const headings = (s: ReturnType<typeof sent>, id: string): string[] =>
  (s.pages.find((p) => p[0] === id)?.[2] as string[] | undefined) ?? [];

describe('selectKnowledge on the steps of the system page and on over-budget notes', () => {
  it('the system page counts for the steps only when no topic page leads; a leading topic page counts its own steps section', () => {
    const s = stepsNotes();
    const alone = selectKnowledge(s, 'what are the steps of a zorblat request');
    expect(alone).toMatchObject({ coverage: 'covered', reasons: [], systemMatch: true, topicIds: [] });
    const led = selectKnowledge(s, 'what are the steps of a zorblat request in the queue');
    expect(led).toMatchObject({ coverage: 'thin', reasons: ['no-steps'], systemMatch: true, topicIds: ['queue'] });
    const other = selectKnowledge(s, 'how does billing work');
    expect(other).toMatchObject({ coverage: 'thin', reasons: ['no-steps'], systemMatch: false, topicIds: ['billing'] });
    // Both topic pages are sent in each case, since the notes are small.
    for (const sel of [alone, led, other]) expect(sel.pages.map((p) => p.id)).toEqual(['billing', 'queue']);
  });

  describe('over-budget notes', () => {
    let s: ReturnType<typeof overBudgetNotes>;
    beforeEach(() => {
      s = overBudgetNotes();
    });
    const ctxs: SelectContext[] = [
      {},
      { semantic: ['quiet', 'exports', 'bravo', 'nowhere'] },
      { activeTopics: ['quiet', 'alpha'] },
      { semantic: ['quiet'], semanticSections: [sectionKey('alpha', 'Small'), sectionKey('exports', 'Export two')] },
    ];
    const cases = ['where is the ledger kept', 'zebra xylophone'].flatMap((q) => ctxs.map((c) => [q, c] as const));

    it('is chosen per question and never sends more than the section budget', () => {
      expect(selectKnowledge(s, 'x').perQuestion).toBe(true);
      expect(s.notes.noteIdsWithSections().has('exports')).toBe(true);
      for (const [q, ctx] of cases) {
        const sel = selectKnowledge(s, q, ctx);
        expect(sel.perQuestion).toBe(true);
        expect(
          sel.pages.reduce((a, p) => a + p.text.length, 0),
          q,
        ).toBeLessThanOrEqual(SECTION_BUDGET_CHARS);
      }
    });

    it('a question that matches sends the pages it needs, and the pages of a prior come first', () => {
      const plain = selectKnowledge(s, 'where is the ledger kept');
      expect(plain.coverage).toBe('covered');
      expect(plain.topicIds[0]).toBe('alpha');
      const viaMeaning = selectKnowledge(s, 'where is the ledger kept', ctxs[1]);
      expect(viaMeaning.topicIds.slice(0, 3)).toEqual(['quiet', 'bravo', 'exports']);
      const sections = sent(viaMeaning);
      expect(headings(sections, 'exports')).toEqual(['Export one', 'Export two']);
      expect(headings(sections, 'bravo')).toContain('Tail');
      expect(selectKnowledge(s, 'where is the ledger kept', ctxs[2]).topicIds.slice(0, 2)).toEqual(['alpha', 'quiet']);
    });

    it('a section that does not fit with the long one is left out, and a chosen small section is sent', () => {
      const kept = sent(selectKnowledge(s, 'where is the ledger kept', ctxs[1]));
      expect(headings(kept, 'alpha')).toEqual([]);
      const chosen = sent(selectKnowledge(s, 'where is the ledger kept', ctxs[3]));
      expect(headings(chosen, 'exports')).toEqual(['Export one', 'Export two']);
    });

    it('a question that matches nothing says so, and sends only what the context chose', () => {
      const none = selectKnowledge(s, 'zebra xylophone');
      expect(none).toMatchObject({ coverage: 'none', reasons: ['no-match'] });
      expect(none.pages).toEqual([]);
      const chosen = sent(selectKnowledge(s, 'zebra xylophone', ctxs[3]));
      expect(chosen.reasons).toEqual(['no-match']);
      expect(headings(chosen, 'exports')).toEqual(['Export two']);
    });
  });
});
