import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { mapInput } from '../../../src/main/brain/understand/map';
import { pageInput } from '../../../src/main/brain/understand/page-text';
import { systemInput } from '../../../src/main/brain/understand/system-page';
import { parseDecisions } from '../../../src/main/brain/understand/decisions/parse';
import { scriptedNotesRun } from './notes-scripted';
import type { RunAgentOptions } from '../../../src/main/services/llm/ai-sdk';

// The scripted run calls each tool's execute directly, so the real schemas are never applied when Playwright runs.
// This is the only check that what it hands in still satisfies them.
describe('scriptedNotesRun', () => {
  const handIn = async (name: string): Promise<unknown> => {
    const calls: unknown[] = [];
    const tool = { description: '', inputSchema: z.any(), execute: async (i: unknown) => (calls.push(i), {}) };
    await scriptedNotesRun(0)({ tools: { [name]: tool }, signal: undefined } as unknown as RunAgentOptions);
    return calls[0];
  };

  it('hands in a map, a system page and a page that the real hand-in schemas accept', async () => {
    expect(mapInput.safeParse(await handIn('submit_map')).success).toBe(true);
    expect(systemInput.safeParse(await handIn('submit_system')).success).toBe(true);
    expect(pageInput.safeParse(await handIn('submit_page')).success).toBe(true);
  });

  it('answers a history read (a call with no tools) with a reply the real parser accepts', async () => {
    const out = await scriptedNotesRun(0)({ tools: {}, signal: undefined } as unknown as RunAgentOptions);
    expect(parseDecisions(out.text).malformed).toBe(false);
  });
});
