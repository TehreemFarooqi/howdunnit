import { describe, expect, it } from 'vitest';
import { citationBlockIds, toAnthropicParams, toDocumentBlock } from '../../../../src/main/services/llm/anthropic';
import type { LlmRequest, SourceDocument } from '../../../../src/shared/types';

const documents: SourceDocument[] = [
  {
    id: 'D1',
    kind: 'code',
    title: 'src/queue.ts',
    blocks: [
      { id: 'S1', text: 'block one' },
      { id: 'S2', text: 'block two' },
    ],
  },
  { id: 'D2', kind: 'history', title: 'Claude Code session: T', blocks: [{ id: 'S3', text: 'block three' }] },
];
const req: LlmRequest = {
  system: [{ text: 'rules', cacheable: true }],
  documents,
  messages: [{ role: 'user', content: 'Question: where?' }],
  model: 'claude-sonnet-5-5',
  maxTokens: 700,
};

type Block = Record<string, unknown>;
const userContent = (): Block[] => (toAnthropicParams(req).messages[0] as unknown as { content: Block[] }).content;

describe('Anthropic request with source documents', () => {
  it('sends one citation-enabled custom-content document per source document, one text block per evidence block', () => {
    const docs = userContent().slice(0, 2);
    expect(docs.map((d) => d.type)).toEqual(['document', 'document']);
    for (const d of docs) expect(d.citations).toEqual({ enabled: true });
    expect(docs[0].source).toEqual({
      type: 'content',
      content: [
        { type: 'text', text: 'block one' },
        { type: 'text', text: 'block two' },
      ],
    });
    expect(docs[0].title).toBe('src/queue.ts');
  });

  it('marks the documents as untrusted data in their context', () => {
    expect(String(toDocumentBlock(documents[0]).context)).toMatch(/untrusted/i);
  });

  it('puts the question last, as the only plain text block', () => {
    const content = userContent();
    expect(content).toHaveLength(3);
    expect(content[2]).toEqual({ type: 'text', text: 'Question: where?' });
  });

  it('caches only the rules block, and sends no temperature, top_p or top_k', () => {
    const p = toAnthropicParams(req);
    expect(p.system[0]).toMatchObject({ cache_control: { type: 'ephemeral' } });
    expect(JSON.stringify(userContent())).not.toContain('cache_control');
    expect(JSON.stringify(p)).not.toMatch(/temperature|top_p|top_k/);
    expect(p.model).toBe('claude-sonnet-5-5');
    expect(p.thinking).toEqual({ type: 'between_tools' });
    expect(p.stream).toBe(true);
  });

  it('leaves the messages alone when there are no documents', () => {
    const p = toAnthropicParams({ ...req, documents: undefined });
    expect(p.messages).toEqual(req.messages);
  });
});

describe('citationBlockIds', () => {
  const at = (document_index: number, start: number, end: number) => ({
    type: 'content_block_location',
    document_index,
    start_block_index: start,
    end_block_index: end,
  });
  it('maps the cited block range of a document to block ids (end is exclusive)', () => {
    expect(citationBlockIds(documents, at(0, 0, 1))).toEqual(['S1']);
    expect(citationBlockIds(documents, at(0, 0, 2))).toEqual(['S1', 'S2']);
    expect(citationBlockIds(documents, at(1, 0, 1))).toEqual(['S3']);
  });
  it('drops anything out of range or of another citation type', () => {
    expect(citationBlockIds(documents, at(5, 0, 1))).toEqual([]);
    expect(citationBlockIds(documents, at(-1, 0, 1))).toEqual([]);
    expect(citationBlockIds(documents, at(0, 2, 9))).toEqual([]);
    expect(citationBlockIds(documents, at(0, 1, 1))).toEqual([]);
    expect(citationBlockIds(documents, { type: 'char_location', document_index: 0 })).toEqual([]);
    expect(citationBlockIds(documents, { type: 'content_block_location' })).toEqual([]);
  });
});
