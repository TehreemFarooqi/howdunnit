import { describe, expect, it } from 'vitest';
import { NOTES_BUDGET_CHARS, SECTION_BUDGET_CHARS, selectKnowledge } from '../../../../src/main/brain/retrieve/select';
import { projectNotes, QUESTIONS, contexts, IDS } from '../../../helpers/select-notes';

const total = (pages: Array<{ text: string }>): number => pages.reduce((a, p) => a + p.text.length, 0);

describe('selectKnowledge keeps to the budget and puts what the question needs first', () => {
  it('notes that fit the budget are sent whole, for every question and context', () => {
    const s = projectNotes(0);
    expect(total(selectKnowledge(s, 'x').pages)).toBeLessThan(NOTES_BUDGET_CHARS);
    for (const q of QUESTIONS) {
      for (const ctx of contexts()) {
        const sel = selectKnowledge(s, q, ctx);
        expect(sel.perQuestion, q).toBe(false);
        expect(sel.pages.map((p) => p.id).sort(), q).toEqual([...IDS].sort());
        expect(total(sel.pages), q).toBeLessThan(NOTES_BUDGET_CHARS);
      }
    }
  });

  it('a question that names a topic and a decision is matched to them', () => {
    const s = projectNotes(0);
    const queue = selectKnowledge(s, 'why is the queue stored in SQLite');
    expect(queue.topicIds).toContain('queue');
    expect(queue.decisions.map((d) => d.id)).toEqual(['d1']);
    expect(selectKnowledge(s, 'Billing runs').topicIds).toContain('billing');
    expect(selectKnowledge(s, 'how does invoicing work').topicIds).toContain('billing');
  });

  it('notes over the budget is chosen per question and stays within the section budget', () => {
    const s = projectNotes(150);
    expect(selectKnowledge(s, 'x').perQuestion).toBe(true);
    for (const q of QUESTIONS) {
      for (const ctx of contexts()) {
        const sel = selectKnowledge(s, q, ctx);
        expect(sel.perQuestion, q).toBe(true);
        expect(total(sel.pages), q).toBeLessThanOrEqual(SECTION_BUDGET_CHARS);
      }
    }
  });

  it('notes over the budget still sends the page a question names, and puts its topic first', () => {
    const s = projectNotes(150);
    const queue = selectKnowledge(s, 'why is the queue stored in SQLite');
    expect(queue.topicIds[0]).toBe('queue');
    expect(queue.pages.map((p) => p.id)).toContain('queue');
    const billing = selectKnowledge(s, 'Billing runs');
    expect(billing.topicIds[0]).toBe('billing');
    expect(billing.pages.map((p) => p.id)).toContain('billing');
  });
});
