import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCachePrefixRequest, prepareAsk } from '../../../../src/main/brain/answer/pipeline';
import { buildAnswerRequest, CACHE_TTL } from '../../../../src/main/brain/answer/prompt';
import { Store } from '../../../../src/main/brain/index/store';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { toAnthropicParams } from '../../../../src/main/services/llm/anthropic';
import { warmAnswerCache, type WarmDeps } from '../../../../src/main/services/meeting/cache-warm';
import type { LlmEvent, LlmRequest } from '../../../../src/shared/types';

// The request that loads the answering provider's prompt cache when a meeting starts. Synthetic notes only; no network.

const base = { links: [], related: [], status: 'ok', model: 'm' };
let open: Store[] = [];
afterEach(() => {
  for (const s of open) s.close();
  open = [];
});

function projectNotes(pages: number, pageChars = 100): Store {
  const s = new Store(':memory:');
  open.push(s);
  const t = new NoteTree(s);
  t.put({ id: 'system', kind: 'system', parent: null, title: 'Overview', text: '## Purpose\nA job service.', ...base });
  for (let i = 0; i < pages; i++) {
    t.put({
      id: `p${String(i).padStart(2, '0')}`,
      kind: 'feature',
      parent: 'system',
      title: `Page ${i}`,
      text: `## Summary\nkw${i} shared\n${'y'.repeat(pageChars)}`,
      ...base,
    });
  }
  return s;
}

/** The part of an Anthropic request the cache keys on: the system blocks and the message content up to and including the last cache mark. */
function cachedPrefix(req: LlmRequest): string {
  const p = toAnthropicParams(req);
  const content = p.messages[0].content as Array<{ cache_control?: unknown }>;
  const upTo = content.map((c) => c.cache_control !== undefined).lastIndexOf(true);
  return JSON.stringify({
    system: p.system,
    content: content.slice(0, upTo + 1),
    model: p.model,
    thinking: (p as { thinking?: unknown }).thinking,
  });
}

const answerFor = (s: Store, question: string): LlmRequest => {
  const r = prepareAsk(s, {
    projectDir: 'x',
    question,
    model: 'claude-sonnet-5-5',
    maxTokens: 400,
    nativeCitations: true,
    heard: ['Others: where is the queue'],
    written: true,
    notes: {},
  }).request;
  if (!r) throw new Error('no request');
  return r;
};

describe('the cacheable prefix of a meeting answer', () => {
  it('is exactly what the answers send, for notes that fit and for notes that do not', () => {
    for (const s of [projectNotes(3), projectNotes(14, 4_970)]) {
      const warm = buildCachePrefixRequest(s, { projectDir: 'x', model: 'claude-sonnet-5-5', nativeCitations: true });
      expect(warm).not.toBeNull();
      expect(cachedPrefix(warm!)).toBe(cachedPrefix(answerFor(s, 'kw1 shared')));
      expect(cachedPrefix(warm!)).toBe(cachedPrefix(answerFor(s, 'kw9 something else')));
    }
  });

  it('asks for the smallest output, carries no speech, and marks the cache with the meeting lifetime', () => {
    const warm = buildCachePrefixRequest(projectNotes(3), {
      projectDir: 'x',
      model: 'claude-sonnet-5-5',
      nativeCitations: true,
    })!;
    expect(warm.maxTokens).toBe(16);
    expect(warm.cacheTtl).toBe(CACHE_TTL);
    const answer = answerFor(projectNotes(3), 'kw1');
    expect(answer.cacheTtl).toBe(CACHE_TTL); // the answers send the same lifetime
    expect(warm.effort).toBe('low'); // and the same effort, so the warm request and the answers agree on every setting
    expect(toAnthropicParams(warm).output_config).toEqual(toAnthropicParams(answer).output_config);
    expect(warm.messages[0].content).not.toContain('where is the queue');
    expect(JSON.stringify(warm)).not.toContain('where is the queue');
  });

  it('is null when there are no notes to cache', () => {
    const s = new Store(':memory:');
    open.push(s);
    expect(buildCachePrefixRequest(s, { projectDir: 'x', model: 'm', nativeCitations: true })).toBeNull();
  });

  it('a typed answer keeps the default lifetime and the default effort; a heard question asks for the low effort level', () => {
    const typed = buildAnswerRequest({
      question: 'q',
      evidence: { documents: [], references: {}, totalChars: 0 },
      model: 'm',
      maxTokens: 10,
      nativeCitations: true,
    });
    expect(typed.cacheTtl).toBeUndefined();
    expect(typed.effort).toBeUndefined();
    expect(answerFor(projectNotes(3), 'kw1').effort).toBe('low');
  });
});

describe('the lifetime on the wire', () => {
  it('Anthropic gives the system block and cached document the one-hour lifetime when asked, else the default', () => {
    const s = projectNotes(3);
    const warm = buildCachePrefixRequest(s, { projectDir: 'x', model: 'claude-sonnet-5-5', nativeCitations: true })!;
    const p = toAnthropicParams(warm);
    expect(p.system[0].cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });
    const marks = (p.messages[0].content as Array<{ cache_control?: unknown }>)
      .map((c) => c.cache_control)
      .filter((c) => c !== undefined);
    expect(marks).toEqual([{ type: 'ephemeral', ttl: '1h' }]);
    expect(p.max_tokens).toBe(16);
    expect('temperature' in p).toBe(false);
    const typed = toAnthropicParams({ ...warm, cacheTtl: undefined });
    expect(typed.system[0].cache_control).toEqual({ type: 'ephemeral' });
  });
});

type Stream = (req: LlmRequest, signal: AbortSignal) => AsyncIterable<LlmEvent>;

function deps(over: Partial<WarmDeps> = {}) {
  const store = projectNotes(3);
  const streams: LlmRequest[] = [];
  const stream = vi.fn<Stream>(async function* (req) {
    streams.push(req);
    yield { type: 'delta', text: 'x' };
    yield { type: 'usage', inputTokens: 10, outputTokens: 1, cacheWriteTokens: 9 };
    yield { type: 'done', end: 'complete' };
  });
  const d: WarmDeps = {
    provider: () => ({
      id: 'anthropic',
      capabilities: {
        nativeCitations: true,
        promptCaching: true,
        streaming: true,
        toolUse: true,
        strictTools: false,
        cachedAgentSteps: false,
        storeOptOut: false,
      },
      stream,
    }),
    model: () => 'claude-sonnet-5-5',
    project: () => ({ path: 'x' }),
    withStore: (_id, f) => f(store),
    notesInUse: () => true,
    ...over,
  };
  return { d, stream, streams };
}

describe('warmAnswerCache', () => {
  it('sends one request with the cacheable prefix and nothing heard', async () => {
    const { d, stream, streams } = deps();
    await warmAnswerCache('p1', new AbortController().signal, d);
    expect(stream).toHaveBeenCalledOnce();
    expect(streams[0].maxTokens).toBe(16);
    expect(streams[0].cacheTtl).toBe(CACHE_TTL);
    expect(streams[0].documents?.some((x) => x.cacheable)).toBe(true);
  });

  it('is skipped without prompt caching, a model or a project, and while the agreement to send is off', async () => {
    const nocacheStream = vi.fn<Stream>();
    const nocache = deps({
      provider: () => ({
        id: 'gemini',
        capabilities: {
          nativeCitations: false,
          promptCaching: false,
          streaming: true,
          toolUse: true,
          strictTools: false,
          cachedAgentSteps: false,
          storeOptOut: false,
        },
        stream: nocacheStream,
      }),
    });
    await warmAnswerCache('p1', new AbortController().signal, nocache.d);
    const nomodel = deps({ model: () => '' });
    await warmAnswerCache('p1', new AbortController().signal, nomodel.d);
    const noproject = deps({ project: () => undefined });
    await warmAnswerCache('p1', new AbortController().signal, noproject.d);
    const noconsent = deps({ notesInUse: () => false });
    await warmAnswerCache('p1', new AbortController().signal, noconsent.d);
    for (const x of [nomodel, noproject, noconsent]) expect(x.stream).not.toHaveBeenCalled();
    expect(nocacheStream).not.toHaveBeenCalled();
  });

  it('a failure is silent and throws nothing', async () => {
    const failing = deps({
      provider: () => ({
        id: 'anthropic',
        capabilities: {
          nativeCitations: true,
          promptCaching: true,
          streaming: true,
          toolUse: true,
          strictTools: false,
          cachedAgentSteps: false,
          storeOptOut: false,
        },
        stream: () => ({
          [Symbol.asyncIterator]: () => ({
            next: () => Promise.reject(Object.assign(new Error('secret detail'), { status: 500 })),
          }),
        }),
      }),
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    await expect(warmAnswerCache('p1', new AbortController().signal, failing.d)).resolves.toBeUndefined();
    for (const spy of [log, warn, info]) expect(JSON.stringify(spy.mock.calls)).not.toContain('secret detail');
    const throwing = deps({
      withStore: () => {
        throw new Error('index gone');
      },
    });
    await expect(warmAnswerCache('p1', new AbortController().signal, throwing.d)).resolves.toBeUndefined();
  });

  it('passes the signal on, so the end of the meeting stops it', async () => {
    const seen: AbortSignal[] = [];
    const { d } = deps({
      provider: () => ({
        id: 'anthropic',
        capabilities: {
          nativeCitations: true,
          promptCaching: true,
          streaming: true,
          toolUse: true,
          strictTools: false,
          cachedAgentSteps: false,
          storeOptOut: false,
        },
        stream: (_req: LlmRequest, signal: AbortSignal) => {
          seen.push(signal);
          return (async function* (): AsyncIterable<LlmEvent> {
            yield { type: 'done', end: 'complete' };
          })();
        },
      }),
    });
    const c = new AbortController();
    await warmAnswerCache('p1', c.signal, d);
    expect(seen[0]).toBe(c.signal);
  });
});
