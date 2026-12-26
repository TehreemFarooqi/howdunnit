import { buildCachePrefixRequest } from '../../brain/answer/pipeline';
import type { Store } from '../../brain/index/store';
import type { LlmEvent, LlmRequest } from '../../../shared/types';
import type { ProviderCapabilities } from '../llm/provider';

// The request that loads the answering provider's prompt cache when a meeting starts, so that the first question of the meeting does not pay
// for a cold cache. It sends what of the project notes every question sends first and the project's agreement already covers (the
// answer rules and the overview) and nothing that was heard: no speech exists yet, and none is ever put in it. It shows nothing and changes nothing: any failure
// ends it silently. It is made once per meeting, by the service, after the agreement.

export interface WarmDeps {
  /** The answers provider. */
  provider(): {
    id: string;
    capabilities: ProviderCapabilities;
    stream(req: LlmRequest, signal: AbortSignal): AsyncIterable<LlmEvent>;
  };
  /** The model the answers use ('' when none is chosen). */
  model(): string;
  project(id: string): { path: string } | undefined;
  /** Runs `f` over the project's index; null when it has none. The store is closed afterwards. */
  withStore<T>(projectId: string, f: (store: Store) => T): T | null;
  /** The project notes may be used (the agreement is on record and a page is written). */
  notesInUse(store: Store): boolean;
}

/** Sends the one request. Resolves when it has ended, whatever happened; never rejects and never logs. */
export async function warmAnswerCache(projectId: string, signal: AbortSignal, deps: WarmDeps): Promise<void> {
  try {
    const provider = deps.provider();
    if (!provider.capabilities.promptCaching) return;
    const model = deps.model();
    if (model.trim() === '') return;
    const project = deps.project(projectId);
    if (!project) return;
    const request = deps.withStore(projectId, (store) =>
      deps.notesInUse(store)
        ? buildCachePrefixRequest(store, {
            projectDir: project.path,
            model,
            nativeCitations: provider.capabilities.nativeCitations,
          })
        : null,
    );
    if (!request || signal.aborted) return;
    // The reply is read to its end so the provider finishes writing the cache; nothing of it is kept.
    for await (const _event of provider.stream(request, signal)) void _event;
  } catch {
    // a cold cache is only slower: nothing is shown and nothing else changes
  }
}
