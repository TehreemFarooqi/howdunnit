import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Store } from '../../../../src/main/brain/index/store';
import { buildNotes } from '../../../../src/main/services/notes/build/orchestrator';
import { buildDeps, newStore } from '../../../helpers/staged-agent';
import type { NotesBuildDeps } from '../../../../src/main/services/notes/build/types';
import { ERROR_TEXT } from '../../../../src/main/services/notes/build/messages';
import { MEETING_RUNNING, PREPARE_FIRST } from '../../../../src/main/services/project/consent-text';

// The rules of the build job that hold before and at the start of a preparation.

let store: Store;
let dir: string;
beforeEach(() => {
  store = newStore();
});
afterEach(() => {
  store.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = '';
});

describe('buildNotes', () => {
  describe('any provider', () => {
    it('ends with no-tools and a fixed message when the model cannot use tools', async () => {
      const r = await buildNotes(
        buildDeps(store, {
          run: async () => {
            throw new Error('registry.ollama.ai/library/tiny does not support tools');
          },
        }),
      );
      expect(r.reason).toBe('no-tools');
      expect(r.message).toBe(
        "This model can't use tools, so it can't write the project notes. Choose another model in Settings.",
      );
    });
  });

  describe('stopping', () => {
    it('ends with not-indexed and the prepare-first sentence when the project has no finished index', async () => {
      vi.spyOn(store.fileTable, 'hasCurrentFileIndex').mockReturnValue(false);
      const run = vi.fn<NonNullable<NotesBuildDeps['run']>>();
      const r = await buildNotes(buildDeps(store, { run }));
      expect(r.reason).toBe('not-indexed');
      expect(r.message).toBe(PREPARE_FIRST);
      expect(run).not.toHaveBeenCalled();
    });

    it('a provider error with no stop still ends as error', async () => {
      const r = await buildNotes(
        buildDeps(newStore(), {
          run: async () => {
            throw new Error('fetch failed');
          },
        }),
      );
      expect(r.reason).toBe('error');
    });

    it('refuses to start during a meeting, while indexing, without consent, without a key or model, and does not call the model', async () => {
      const run = vi.fn<NonNullable<NotesBuildDeps['run']>>();
      const never = await buildNotes(buildDeps(store, { run, meetingActive: () => true }));
      expect([never.reason, never.message]).toEqual(['meeting', MEETING_RUNNING]);
      expect((await buildNotes(buildDeps(store, { run, isIndexing: () => true }))).reason).toBe('indexing');
      expect((await buildNotes(buildDeps(store, { run, consent: () => null }))).reason).toBe('consent');
      expect((await buildNotes(buildDeps(store, { run, consent: () => ({ on: false }) }))).reason).toBe('consent');
      expect((await buildNotes(buildDeps(store, { run, llm: () => null }))).reason).toBe('key');
      expect(
        (
          await buildNotes(
            buildDeps(store, { run, llm: () => ({ provider: 'ollama', model: '', apiKey: null, pricing: 'free' }) }),
          )
        ).reason,
      ).toBe('no-model');
      expect(
        (
          await buildNotes(
            buildDeps(store, { run, llm: () => ({ provider: 'ollama', model: '', apiKey: null, pricing: 'free' }) }),
          )
        ).message,
      ).toBe('Choose a model for this provider first.');
      expect(run).not.toHaveBeenCalled();
    });

    it('reports an opening reply with no text as a failed map', async () => {
      const r = await buildNotes(
        buildDeps(store, {
          run: async () => ({
            text: '',
            toolCalls: [],
            usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCost: 0 },
            stoppedAtStepLimit: false,
          }),
        }),
      );
      expect([r.reason, r.message]).toEqual(['error', ERROR_TEXT.unreadable]);
    });
  });
});
