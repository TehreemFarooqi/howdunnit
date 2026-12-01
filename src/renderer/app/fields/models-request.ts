import type { requestGate } from '../../common/request-gate';

/** The provider, its address or its key changed: the list on screen is of the old settings. Empties it, and drops any reply still on its way. */
export function resetModels<M>(gate: ReturnType<typeof requestGate>, onModels: (models: M[]) => void): void {
  gate.invalidate();
  onModels([]);
}

/**
 * A model-list request whose guards are taken when it is made, not when it runs. The address commit makes it at the event and runs it
 * once the save resolves; a provider change in between invalidates the gate, so the list of the old provider is dropped.
 */
export function modelsRequest<M>(
  gate: ReturnType<typeof requestGate>,
  ask: () => Promise<M>,
  onModels: (models: M) => void,
  onFail: () => void,
): () => Promise<void> {
  const show = gate.guard(onModels);
  const fail = gate.guard(onFail);
  return () => ask().then(show, fail);
}
