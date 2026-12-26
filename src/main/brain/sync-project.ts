import { syncIndex, type SyncOptions } from './index/sync';
import { recomputeStatuses } from './understand/decisions';
import { refreshFacts } from './understand/facts/refresh';
import { hasGuideText } from './understand/guide/pack';
import type { Coverage } from './types';

export type { SyncOptions };

/** A sync of the project's index followed by the facts and the decision-status refresh: what every caller outside the index layer runs. */
export async function syncProject(o: SyncOptions): Promise<Coverage> {
  return syncIndex({
    ...o,
    holdsNothing: async (store) => !(await hasGuideText(store)),
    afterHistory: async (store, c) => {
      refreshFacts(store);
      // Statuses and the rendered decision documents follow what the index holds now; prune only when git and the history folder were both read.
      try {
        await recomputeStatuses(store, c);
      } catch {
        console.warn('decision records could not be refreshed; keeping the earlier ones');
      }
    },
  });
}
