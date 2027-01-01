import type { AccountRun } from '../account/run-log';
import { existsSync } from 'node:fs';
import { storedCoverageSummary } from '../../brain/index/coverage';
import { Store } from '../../brain/index/store';
import type { WarmDeps } from './cache-warm';
import { getLlmProvider } from '../llm/registry';
import { notesInUse } from '../notes/notes-usable';
import { getProject, indexPathFor } from '../project/projects';
import { providerContext } from '../config/provider-context';
import { settings } from '../config/settings';

/** What the cache request at meeting start reads: the answers provider, the answer model and the project's index. */
export function defaultWarmDeps(account?: AccountRun | null): WarmDeps {
  return {
    provider: () => {
      const cfg = settings().get();
      const id = cfg.llm.provider;
      const p = getLlmProvider(id);
      return {
        id,
        capabilities: p.capabilities,
        stream: (req, signal) =>
          p.stream(req, { ...providerContext(id, cfg), ...(account ? { run: account.tag } : {}), signal }),
      };
    },
    model: () => settings().get().llm.model,
    project: (id) => getProject(id),
    withStore: (id, f) => {
      const path = indexPathFor(id);
      if (!existsSync(path) || storedCoverageSummary(path) === null) return null;
      const store = new Store(path);
      try {
        return f(store);
      } finally {
        store.close();
      }
    },
    notesInUse,
  };
}
