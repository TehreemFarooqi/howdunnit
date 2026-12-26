import { afterEach, describe, expect, it, vi } from 'vitest';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { buildNotes } from '../../../../src/main/services/notes/build/orchestrator';
import { estimateCost } from '../../../../src/main/services/llm/prices';
import { MODEL, buildDeps } from '../../../helpers/staged-agent';
import { PARTS, chaptersText, codeStore, openingText, partText, sentencesFor } from '../../../helpers/guide-agent';

// The staged build with the real agent loop and the real Anthropic provider, against a stubbed fetch: no network. The
// stub answers each request from what it asks for, as a stream where the request asks for one.
afterEach(() => vi.unstubAllGlobals());

function reply(text: string, model: string, usage: [number, number], stream: boolean): Response {
  const message = {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model,
    content: [] as unknown[],
    stop_reason: null as string | null,
    stop_sequence: null,
    usage: { input_tokens: usage[0], output_tokens: 1 },
  };
  if (!stream) {
    const body = {
      ...message,
      content: [{ type: 'text', text }],
      stop_reason: 'end_turn',
      usage: { input_tokens: usage[0], output_tokens: usage[1] },
    };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  const events = [
    { type: 'message_start', message },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: usage[1] },
    },
    { type: 'message_stop' },
  ];
  return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

/** The text of the last message of a request. */
function asked(messages: Array<{ content: unknown }>): string {
  const last = messages.at(-1)!.content;
  return typeof last === 'string' ? last : (last as Array<{ text?: string }>).map((c) => c.text ?? '').join('');
}

function answerTo(message: string): string {
  if (/^=== file \d+: /m.test(message)) return sentencesFor(message);
  if (message.startsWith('Write the opening')) return openingText(PARTS);
  const named = /Now write these parts of the guide: (.+)\. The other parts/.exec(message)?.[1];
  if (named) return [...named.matchAll(/"([^"]+)"/g)].map((m) => partText(m[1])).join('\n\n');
  return chaptersText();
}

describe('buildNotes with the real agent loop and a stubbed fetch', () => {
  it('runs every stage through the provider seam: stores pages, sends max_tokens, no temperature, counts usage', async () => {
    const costs: number[] = [];
    const fetchSpy = vi.fn(async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { model: string; stream?: boolean; messages: { content: unknown }[] };
      const usage: [number, number] = [4000, 200];
      costs.push(estimateCost(body.model, ...usage)!);
      return reply(answerTo(asked(body.messages)), body.model, usage, body.stream === true);
    });
    vi.stubGlobal('fetch', fetchSpy);
    const store = codeStore();
    try {
      const r = await buildNotes(buildDeps(store));
      expect(r.reason).toBe('finished');
      expect(r.written.sort()).toEqual(['app', 'billing', 'deploy', 'extra', 'queue', 'settings', 'system']);
      expect(new NoteTree(store).node('queue')!.links.map((l) => l.path)).toContain('src/queue.ts');
      expect(store.entries.someUnread()).toBe(false);
      expect(r.spentUsd).toBeCloseTo(
        costs.reduce((a, b) => a + b, 0),
        10,
      );
      expect(r.steps).toBe(fetchSpy.mock.calls.length);
      const bodies = fetchSpy.mock.calls.map((call) => {
        expect(String(call[0])).toMatch(/^https:\/\/api\.anthropic\.com\//);
        return JSON.parse(String(call[1].body)) as Record<string, unknown> & {
          system: Record<string, unknown>[];
          messages: { content: unknown }[];
        };
      });
      for (const body of bodies) {
        expect(body.max_tokens).toBeGreaterThan(0);
        for (const k of ['temperature', 'top_p', 'top_k', 'tools']) expect(body).not.toHaveProperty(k);
      }
      // The calls of the guide share its cache marks: the system block and the last message, at most four breakpoints.
      const guide = bodies.filter((b) => b.model === MODEL);
      expect(guide).toHaveLength(4); // the opening, the parts in two calls and the closing chapters
      for (const b of guide) {
        expect(b.system.at(-1)!.cache_control).toEqual({ type: 'ephemeral' });
        const last = b.messages.at(-1)!.content;
        expect((Array.isArray(last) ? last.at(-1) : last) as Record<string, unknown>).toHaveProperty('cache_control', {
          type: 'ephemeral',
        });
        expect((JSON.stringify(b).match(/"cache_control"/g) ?? []).length).toBeLessThanOrEqual(4);
      }
    } finally {
      store.close();
    }
  });
});
