import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Store } from '../../../../src/main/brain/index/store';
import { buildNotes } from '../../../../src/main/services/notes/build/orchestrator';
import type { BuildProgress, NotesBuildDeps } from '../../../../src/main/services/notes/build/types';
import { buildDeps, newStore } from '../../../helpers/staged-agent';
import { ERROR_TEXT } from '../../../../src/main/services/notes/build/messages';
import { codeStore, guideAgent, openingText } from '../../../helpers/guide-agent';

// What holds in every stage of a build: the price shown, consent, and what is never sent.

let store: Store;
beforeEach(() => {
  store = newStore();
});
afterEach(() => store.close());

describe('the stages as rows', () => {
  it('says the cost is not priced for a provider with free or unknown pricing, and priced for a known one', async () => {
    for (const [pricing, priced] of [
      ['free', false],
      ['unknown', false],
      ['known', true],
    ] as const) {
      const s = newStore();
      try {
        const seen: BuildProgress[] = [];
        await buildNotes(
          buildDeps(s, {
            run: guideAgent().run,
            llm: () => ({ provider: 'anthropic', model: 'm', apiKey: 'test-key-value', pricing }),
            onProgress: (p) => seen.push(p),
          }),
        );
        expect(seen.length).toBeGreaterThan(0);
        expect(seen.every((p) => p.priced === priced)).toBe(true);
      } finally {
        s.close();
      }
    }
  });
});

describe('consent and stop rules hold in every stage', () => {
  it('makes no model call at all without consent', async () => {
    const run = vi.fn<NonNullable<NotesBuildDeps['run']>>();
    expect((await buildNotes(buildDeps(store, { run, consent: () => ({ on: false }) }))).reason).toBe('consent');
    expect((await buildNotes(buildDeps(store, { run, consent: () => null }))).reason).toBe('consent');
    expect(run).not.toHaveBeenCalled();
  });

  it('sends no temperature to the provider seam', async () => {
    const agent = guideAgent();
    const s = codeStore();
    try {
      await buildNotes(buildDeps(s, { run: agent.run }));
    } finally {
      s.close();
    }
    expect(new Set(agent.kinds())).toEqual(new Set(['files', 'opening', 'parts', 'chapters']));
    for (const c of agent.calls) {
      expect(c.opts).not.toHaveProperty('temperature');
      expect(JSON.stringify({ ...c.opts, signal: undefined, onStep: undefined })).not.toContain('temperature');
    }
  });
});

describe('an opening that names no part', () => {
  it('ends the very first build as a failed map', async () => {
    const agent = guideAgent({ reply: (c) => (c.kind === 'opening' ? openingText([]) : undefined) });
    const r = await buildNotes(buildDeps(store, { run: agent.run }));
    expect(r.reason).toBe('error');
    expect(r.message).toBe(ERROR_TEXT.unreadable);
  });
});
