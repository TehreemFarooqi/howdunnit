// Helpers for the build tests that run whole preparations against the scripted agent.
import type { Store } from '../../src/main/brain/index/store';
import type { RunAgentOptions } from '../../src/main/services/llm/ai-sdk';
import { buildNotes } from '../../src/main/services/notes/build/orchestrator';
import { buildDeps, giveText, newStore, rawMap, seedMap, stagedAgent } from './staged-agent';

/** The kind of one model run, read from the tools it is given. */
export function kindOf(o: RunAgentOptions): string {
  const n = Object.keys(o.tools);
  if (n.length === 0) return 'mining';
  if (n.includes('submit_map')) return 'planner';
  if (n.includes('submit_system')) return 'system';
  if (n.includes('submit_settings')) return 'settings-write';
  if (n.includes('done_tracing'))
    return String(o.messages[0].content).includes('The files that define the settings') ? 'settings-trace' : 'trace';
  return n.includes('list_tree') ? 'page-single' : 'page-write';
}

export async function onStore<T>(s: Store, fn: (s: Store) => Promise<T>): Promise<T> {
  try {
    return await fn(s);
  } finally {
    s.close();
  }
}
export const onSeeded = <T>(fn: (s: Store) => Promise<T>): Promise<T> => {
  const s = newStore();
  seedMap(s);
  return onStore(s, fn);
};
export const withSettings = { ...rawMap(), settingsFiles: ['src/app.ts'] };
/** A store with finished notes (pages, a settings page and a system page), handed to `fn`. */
export const onNotes = <T>(fn: (s: Store) => Promise<T>): Promise<T> => {
  const s = newStore();
  giveText(s);
  return onStore(s, async (x) => {
    await buildNotes(buildDeps(x, { run: stagedAgent({ map: withSettings }).run }));
    return fn(x);
  });
};
