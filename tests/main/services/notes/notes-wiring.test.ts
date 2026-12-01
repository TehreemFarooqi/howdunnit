import { describe, expect, it, vi } from 'vitest';
import { realNotesDeps } from '../../../../src/main/services/notes/notes-wiring';

// Only realNotesDeps is read here, so what notes-wiring imports to do its work is stubbed.
vi.mock('../../../../src/main/brain/index/store', () => ({ Store: class {} }));
vi.mock('../../../../src/main/services/project/indexer', () => ({ isIndexing: vi.fn() }));
vi.mock('../../../../src/main/services/llm/registry', () => ({ getLlmProvider: vi.fn() }));
vi.mock('../../../../src/main/services/notes/semantic', () => ({ embedderWhenLoaded: vi.fn() }));
vi.mock('../../../../src/main/services/notes/semantic-sync', () => ({ holdIndex: vi.fn() }));
vi.mock('../../../../src/main/services/config/settings', () => ({ settings: vi.fn() }));

describe('the shared instances of the main process', () => {
  it('the notes service counts a meeting as running exactly while it starts or listens', () => {
    for (const [state, running] of [
      ['idle', false],
      ['starting', true],
      ['listening', true],
      ['error', false],
    ] as const) {
      expect(realNotesDeps({ meeting: () => ({ status: () => ({ state }) }) }).meetingActive(), state).toBe(running);
    }
  });
});
