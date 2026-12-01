import { describe, expect, it, vi } from 'vitest';

// The shared runtime (web-tree-sitter's own .wasm) fails to start: every file then falls back to line patterns, and the
// load-failure list must say so instead of staying empty.
vi.mock('web-tree-sitter', () => ({
  Parser: Object.assign(function Parser() {}, { init: () => Promise.reject(new Error('runtime wasm missing')) }),
  Language: { load: () => Promise.reject(new Error('unused')) },
}));

describe('a runtime that cannot start', () => {
  it('returns no tree and records the grammar as failed', async () => {
    const { parseTree, grammarLoadFailures } = await import('../../../../../src/main/brain/index/parse/runtime');
    expect(await parseTree('typescript', 'export const a = 1;')).toBeNull();
    expect(await parseTree('python', 'x = 1')).toBeNull();
    expect(grammarLoadFailures()).toEqual(['python', 'typescript']);
  });
});
