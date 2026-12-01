import { afterEach, describe, expect, it, vi } from 'vitest';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { buildNotes, MAX_STEP_OUTPUT_TOKENS } from '../../../../src/main/services/notes/build/orchestrator';
import { estimateCost } from '../../../../src/main/services/llm/prices';
import {
  MODEL,
  buildDeps,
  newStore,
  systemFormOf,
  systemText,
  formOf,
  pageText,
  seedMap,
} from '../../../helpers/staged-agent';

// The staged build with the real agent loop and the real Anthropic provider, against a stubbed fetch: no network. The
// stub answers each request by the tools it offers: a tool round first (one list_tree look or the submit), then the end.
afterEach(() => vi.unstubAllGlobals());

function reply(content: unknown[], usage: { input_tokens: number; output_tokens: number }, stop: string): Response {
  const body = {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: MODEL,
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage,
  };
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

describe('buildNotes with the real agent loop and a stubbed fetch', () => {
  it('runs every stage through the provider seam: stores pages, sends max_tokens, no temperature, counts usage', async () => {
    const usages: Array<[number, number]> = [];
    const fetchSpy = vi.fn(async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { tools: { name: string }[]; messages: { content: unknown }[] };
      const names = body.tools.map((t) => t.name);
      const last = body.messages.at(-1)!.content;
      const answered = Array.isArray(last) && last.some((c: { type?: string }) => c.type === 'tool_result');
      const text = JSON.stringify(body.messages[0].content);
      const id = /Id: ([a-z]+)/.exec(text)?.[1] ?? 'x';
      let content: unknown[];
      let usage: [number, number];
      let stop = 'tool_use';
      if (answered) {
        content = [{ type: 'text', text: 'Done.' }];
        usage = [4300, 10];
        stop = 'end_turn';
      } else if (names.includes('submit_system')) {
        content = [{ type: 'tool_use', id: 't1', name: 'submit_system', input: systemFormOf(systemText('sdk')) }];
        usage = [3500, 300];
      } else if (names.includes('done_tracing')) {
        // The tracing run of a page takes no note, so the page is written by the single run that follows.
        content = [{ type: 'tool_use', id: 't3', name: 'done_tracing', input: {} }];
        usage = [4000, 100];
      } else {
        content = [{ type: 'tool_use', id: 't2', name: 'submit_page', input: formOf(pageText(id)) }];
        usage = [4000, 200];
      }
      usages.push(usage);
      return reply(content, { input_tokens: usage[0], output_tokens: usage[1] }, stop);
    });
    vi.stubGlobal('fetch', fetchSpy);
    const store = newStore();
    try {
      seedMap(store);
      const r = await buildNotes(buildDeps(store));
      expect(r.reason).toBe('finished');
      expect(r.written.sort()).toEqual(['app', 'billing', 'deploy', 'extra', 'queue', 'system']);
      expect(new NoteTree(store).node('queue')!.links).toEqual([
        { path: 'src/queue.ts', start: 1, end: 3, section: '## How it goes' },
        { path: 'src/queue.ts', start: 2, end: 6, section: '## How it goes' },
      ]);
      const expected = usages.reduce((a, [x, y]) => a + estimateCost(MODEL, x, y)!, 0);
      expect(r.spentUsd).toBeCloseTo(expected, 10);
      expect(r.steps).toBe(22); // five pages (a tracing run and the single run, two steps each) and the overview, two steps
      expect(r.stages.map((s) => s.name)).toEqual(['pages', 'system']);
      expect(fetchSpy.mock.calls.length).toBe(22);
      for (const call of fetchSpy.mock.calls) {
        const body = JSON.parse(String(call[1].body)) as Record<string, unknown>;
        expect(body.max_tokens).toBe(MAX_STEP_OUTPUT_TOKENS);
        for (const k of ['temperature', 'top_p', 'top_k']) expect(body).not.toHaveProperty(k);
        expect(String(call[0])).toMatch(/^https:\/\/api\.anthropic\.com\//);
      }
      const pageRequest = JSON.parse(String(fetchSpy.mock.calls[2][1].body)) as { tools: { name: string }[] };
      expect(pageRequest.tools.map((t) => t.name).sort()).toEqual([
        'callees',
        'callers',
        'find_symbol',
        'list_tree',
        'read_range',
        'search',
        'submit_page',
      ]);
      // Every request carries the cache marks: the system block and the last message, at most four breakpoints.
      for (const call of fetchSpy.mock.calls.slice(0, 4)) {
        const b = JSON.parse(String(call[1].body)) as {
          system: Record<string, unknown>[];
          messages: { content: unknown }[];
        };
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
