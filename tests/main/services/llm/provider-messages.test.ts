import { afterEach, describe, expect, it, vi } from 'vitest';
import { EVIDENCE_CLOSE, EVIDENCE_OPEN } from '../../../../src/shared/evidence';
import { messagesWithEvidence } from '../../../../src/main/services/llm/provider';
import { geminiProvider } from '../../../../src/main/services/llm/gemini';
import { ollamaProvider } from '../../../../src/main/services/llm/ollama';
import { openaiCompatibleProvider } from '../../../../src/main/services/llm/openai-like';
import type { LlmProvider } from '../../../../src/main/services/llm/provider';
import type { LlmEvent, LlmRequest } from '../../../../src/shared/types';

const req: LlmRequest = {
  system: [{ text: 'rules' }],
  documents: [{ id: 'D1', kind: 'code', title: 'src/a.ts', blocks: [{ id: 'S1', text: 'export const a = 1;' }] }],
  messages: [
    { role: 'user', content: 'earlier' },
    { role: 'assistant', content: 'reply' },
    { role: 'user', content: 'Question: where is a?' },
  ],
  model: 'm',
  maxTokens: 100,
};

afterEach(() => vi.unstubAllGlobals());

describe('messagesWithEvidence', () => {
  it('puts the fenced, labelled evidence before the question in the last user message only', () => {
    const out = messagesWithEvidence(req);
    expect(out.slice(0, 2)).toEqual(req.messages.slice(0, 2));
    const last = out[2].content;
    expect(last.startsWith(EVIDENCE_OPEN)).toBe(true);
    expect(last).toContain('[S1] export const a = 1;');
    expect(last.indexOf(EVIDENCE_CLOSE)).toBeLessThan(last.indexOf('Question: where is a?'));
    expect(last.endsWith('Question: where is a?')).toBe(true);
  });

  it('returns the messages untouched when there are no documents', () => {
    expect(messagesWithEvidence({ ...req, documents: [] })).toBe(req.messages);
    expect(messagesWithEvidence({ ...req, documents: undefined })).toBe(req.messages);
  });
});

describe('providers without native citations', () => {
  it('Ollama sends the labelled evidence in its request body', async () => {
    const bodies: { messages: { role: string; content: string }[] }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init: { body: string }) => {
        bodies.push(JSON.parse(init.body));
        return new Response('{"message":{"content":"ok"},"done":true}\n');
      }),
    );
    const events: LlmEvent[] = [];
    for await (const e of ollamaProvider.stream(req, {
      apiKey: null,
      baseURL: 'http://localhost:11434',
      signal: new AbortController().signal,
    })) {
      events.push(e);
    }
    const last = bodies[0].messages.at(-1)!.content;
    expect(last).toContain('[S1] export const a = 1;');
    expect(last.endsWith('Question: where is a?')).toBe(true);
    expect(events[0]).toEqual({ type: 'delta', text: 'ok' });
  });

  it('OpenAI-compatible and Gemini build their messages through the same helper', async () => {
    // Each provider sends the evidence block once, in the last user message, and no second copy of the conversation.
    const sse = (chunk: unknown, done = false): Response =>
      new Response(`data: ${JSON.stringify(chunk)}\n\n${done ? 'data: [DONE]\n\n' : ''}`, {
        headers: { 'content-type': 'text/event-stream' },
      });
    const sent = async (provider: LlmProvider, reply: () => Response): Promise<unknown> => {
      const bodies: unknown[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: unknown, init: { body: string }) => {
          bodies.push(JSON.parse(init.body));
          return reply();
        }),
      );
      for await (const e of provider.stream(req, {
        apiKey: 'k',
        baseURL: 'http://localhost:1/v1',
        signal: new AbortController().signal,
      }))
        void e;
      expect(bodies, provider.id).toHaveLength(1);
      return bodies[0];
    };
    const compatible = (await sent(openaiCompatibleProvider, () =>
      sse({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }, true),
    )) as { messages: { role: string; content: string }[] };
    const gemini = (await sent(geminiProvider, () =>
      sse({ candidates: [{ content: { parts: [{ text: 'ok' }], role: 'model' }, finishReason: 'STOP' }] }),
    )) as { contents: { parts: { text: string }[] }[] };
    const ollama = (await sent(ollamaProvider, () => new Response('{"message":{"content":"ok"},"done":true}\n'))) as {
      messages: { role: string; content: string }[];
    };
    const conversation: [string, string[]][] = [
      ['openai-compatible', compatible.messages.filter((m) => m.role !== 'system').map((m) => m.content)],
      ['gemini', gemini.contents.map((c) => c.parts[0].text)],
      ['ollama', ollama.messages.filter((m) => m.role !== 'system').map((m) => m.content)],
    ];
    for (const [name, texts] of conversation) {
      expect(texts, name).toHaveLength(req.messages.length);
      expect(texts.slice(0, 2), name).toEqual(['earlier', 'reply']);
      expect(texts[2].startsWith(EVIDENCE_OPEN), name).toBe(true);
      expect(texts[2].split(EVIDENCE_OPEN), name).toHaveLength(2);
      expect(texts[2].endsWith('Question: where is a?'), name).toBe(true);
    }
  });
});

describe('messagesWithEvidence without a user message to carry the evidence', () => {
  it('throws a clear error instead of silently dropping the documents', () => {
    expect(() => messagesWithEvidence({ ...req, messages: [{ role: 'assistant', content: 'hi' }] })).toThrow(
      /no user message/,
    );
    expect(() => messagesWithEvidence({ ...req, messages: [] })).toThrow(/no user message/);
    expect(() => messagesWithEvidence({ ...req, documents: [], messages: [] })).not.toThrow();
  });
});
