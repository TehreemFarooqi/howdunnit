import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Store } from '../../../../../src/main/brain/index/store';
import { SETTINGS_FILES_KEY } from '../../../../../src/main/brain/understand/map';
import { NoteTree } from '../../../../../src/main/brain/understand/tree';
import { createBuildContext } from '../../../../../src/main/services/notes/build/context';
import { writeSettingsPageRun } from '../../../../../src/main/services/notes/build/stage-settings';
import type { RunDeps } from '../../../../../src/main/services/notes/build/types';
import { MODEL, giveText, newStore, seedMap } from '../../../../helpers/staged-agent';

// The settings page reports its own failure: a run that fails while others are in flight must not read or write the build's shared error field.

let store: Store;
beforeEach(() => {
  store = newStore();
  giveText(store);
  seedMap(store);
  store.meta.set(SETTINGS_FILES_KEY, JSON.stringify(['src/app.ts']));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  store.close();
});

describe('the settings page run', () => {
  it('returns the category of its own failure and leaves the shared error field of the build alone', async () => {
    const llm = { provider: 'anthropic' as const, model: MODEL, apiKey: 'test-key-value', pricing: 'known' as const };
    const run: NonNullable<RunDeps['run']> = async () => {
      throw Object.assign(new Error('nope'), { status: 401 });
    };
    const ctx = createBuildContext(
      {
        llm: () => llm,
        currentProvider: () => 'anthropic',
        consent: () => ({ on: true }),
        isIndexing: () => false,
        meetingActive: () => false,
        run,
      },
      { store, tree: new NoteTree(store), projectName: 'example', start: { llm, provider: 'anthropic' } },
    );
    ctx.errorCategory = 'rate limit'; // what another run of the pool left there
    const outcome = await writeSettingsPageRun(ctx);
    expect(outcome.result).toBe('error');
    expect(outcome.category).toBeDefined();
    expect(outcome.category).not.toBe('rate limit');
    expect(ctx.errorCategory).toBe('rate limit');
  });
});
