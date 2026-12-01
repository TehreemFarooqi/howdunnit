import { describe, expect, it } from 'vitest';
import { prepareAsk } from '../../../../src/main/brain/answer/pipeline';
import {
  RULES_LABELLED,
  RULES_MEETING,
  RULES_NATIVE,
  buildAnswerRequest,
} from '../../../../src/main/brain/answer/prompt';
import { Store } from '../../../../src/main/brain/index/store';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { NOTE_HEADER } from '../../../../src/main/brain/retrieve/evidence';

const base = { links: [], related: [], status: 'ok', model: 'm' };
const doc = (kind: 'note' | 'code') => ({
  documents: [{ id: 'D1', kind, title: 't', blocks: [{ id: 'S1', text: 'x' }] }],
  references: {},
  totalChars: 1,
});
const req = (kind: 'note' | 'code', extra: { heard?: string[]; native?: boolean } = {}) =>
  buildAnswerRequest({
    question: 'q',
    evidence: doc(kind),
    model: 'm',
    maxTokens: 10,
    nativeCitations: extra.native ?? true,
    heard: extra.heard,
  });

describe('the notes rule in the prompt', () => {
  it('uses the same brief with or without note documents', () => {
    expect(req('code').system[0].text).toBe(RULES_NATIVE);
    expect(req('code', { native: false }).system[0].text).toBe(RULES_LABELLED);
    expect(req('note').system[0].text).toBe(RULES_NATIVE);
    expect(req('note', { native: false }).system[0].text).toBe(RULES_LABELLED);
    expect(req('note', { heard: ['what is it'] }).system[0].text).toBe(`${RULES_NATIVE}\n\n${RULES_MEETING}`);
  });

  it('keeps the heard text in the user message, not the rules', () => {
    const r = req('note', { heard: ['what is it'] });
    expect(r.messages[0].content).toContain('what is it');
    expect(r.system[0].text).not.toContain('what is it');
  });
});

describe('prepareAsk with notes', () => {
  it('gives no request when only the overview exists and nothing matches', () => {
    const s = new Store(':memory:');
    new NoteTree(s).put({ id: 'system', kind: 'system', parent: null, title: 'Overview', text: '## A\nB', ...base });
    const r = prepareAsk(s, {
      projectDir: 'x',
      question: 'zebra xylophone',
      model: 'm',
      maxTokens: 10,
      nativeCitations: true,
      notes: {},
    });
    expect(r.request).toBeNull();
    s.close();
  });

  it('answers from a matching feature note with the overview first', () => {
    const s = new Store(':memory:');
    const t = new NoteTree(s);
    t.put({ id: 'system', kind: 'system', parent: null, title: 'Overview', text: '## A\nB', ...base });
    t.attachChild('system', {
      id: 'billing',
      kind: 'feature',
      title: 'Billing',
      text: '## What\nBilling makes invoices.',
      ...base,
    });
    const r = prepareAsk(s, {
      projectDir: 'x',
      question: 'how are invoices made',
      model: 'm',
      maxTokens: 10,
      nativeCitations: true,
      notes: {},
    });
    expect(r.request!.documents!.map((d) => d.title)).toEqual(['Project note: Overview', 'Project note: Billing']);
    s.close();
  });

  it('sends all notes byte-identically for any question, last note cacheable, rules block marked', () => {
    const s = new Store(':memory:');
    const t = new NoteTree(s);
    t.put({ id: 'system', kind: 'system', parent: null, title: 'Overview', text: '## A\nB', ...base });
    t.attachChild('system', {
      id: 'billing',
      kind: 'feature',
      title: 'Billing',
      text: '## What\nBilling makes invoices.',
      ...base,
    });
    t.attachChild('system', { id: 'auth', kind: 'feature', title: 'Auth', text: '## What\nLogin sessions.', ...base });
    const ask = (question: string) =>
      prepareAsk(s, { projectDir: 'x', question, model: 'm', maxTokens: 10, nativeCitations: true, notes: {} })
        .request!;
    const a = ask('how are invoices made');
    const b = ask('where do login sessions live');
    const notesOf = (r: typeof a) => JSON.stringify(r.documents!.filter((d) => d.kind === 'note'));
    expect(a.documents!.map((d) => d.title)).toEqual([
      'Project note: Overview',
      'Project note: Auth',
      'Project note: Billing',
    ]);
    expect(notesOf(a)).toBe(notesOf(b));
    expect(a.documents!.filter((d) => d.cacheable).map((d) => d.title)).toEqual(['Project note: Billing']);
    expect(a.system.filter((x) => x.cacheable)).toHaveLength(1);
    s.close();
  });

  it('answers an unrelated question from the notes (the model decides), not a silent NOT_FOUND', () => {
    const s = new Store(':memory:');
    const t = new NoteTree(s);
    t.put({ id: 'system', kind: 'system', parent: null, title: 'Overview', text: '## A\nB', ...base });
    t.attachChild('system', {
      id: 'billing',
      kind: 'feature',
      title: 'Billing',
      text: '## What\nBilling makes invoices.',
      ...base,
    });
    const r = prepareAsk(s, {
      projectDir: 'x',
      question: 'zebra xylophone',
      model: 'm',
      maxTokens: 10,
      nativeCitations: true,
      notes: {},
    });
    expect(r.request).not.toBeNull();
    s.close();
  });
});

describe('providers and note documents', () => {
  const docs = [
    {
      id: 'D1',
      kind: 'note' as const,
      title: 'Project note: Overview',
      blocks: [{ id: 'S1', text: `[${NOTE_HEADER}] Overview\n## A\nB` }],
    },
    { id: 'D2', kind: 'code' as const, title: 'src/a.ts', blocks: [{ id: 'S2', text: 'code' }] },
  ];
  it('renders note blocks as labelled [S#] text for providers without native citations', async () => {
    const { renderDocumentsAsText } = await import('../../../../src/shared/evidence');
    const text = renderDocumentsAsText(docs);
    expect(text).toContain('## Document D1: Project note: Overview');
    expect(text).toContain(`[S1] [${NOTE_HEADER}]`);
    expect(text).toContain('[S2] code');
  });
  it('sends them to Anthropic as citation-enabled documents and maps citations back to the note block', async () => {
    const { toAnthropicParams, citationBlockIds } = await import('../../../../src/main/services/llm/anthropic');
    const params = toAnthropicParams({
      system: [],
      messages: [{ role: 'user', content: 'q' }],
      documents: docs,
      model: 'claude-sonnet-5-5',
      maxTokens: 10,
    });
    const content = params.messages[0].content as { type: string; title?: string; citations?: { enabled: boolean } }[];
    expect(content[0]).toMatchObject({
      type: 'document',
      title: 'Project note: Overview',
      citations: { enabled: true },
    });
    expect(
      citationBlockIds(docs, {
        type: 'content_block_location',
        document_index: 0,
        start_block_index: 0,
        end_block_index: 1,
      }),
    ).toEqual(['S1']);
  });
});
