// Helpers for the build tests that run whole preparations against the scripted agent.
import type { Store } from '../../src/main/brain/index/store';
import { newStore, seedMap } from './staged-agent';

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
