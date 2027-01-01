import { startRun } from '../account/run-log';
import { existsSync } from 'node:fs';
import { notesModelFor } from '../../../shared/models';
import { isMeetingRunning } from '../../../shared/meeting-state';
import { usesCustomAddress } from '../../../shared/provider-endpoints';
import { accountAvailable } from '../../../shared/flavour';
import { knownResetsAt } from '../account/reset-day';
import type { ServerAccountStatus } from '../../../shared/types';
import { lastReadHadPlan, planCheckOf, type AccountReader } from '../account/plan-gate';
import { isAccountProviderId, isProviderId } from '../../../shared/providers';
import type { Settings } from '../../../shared/types';
import { Store } from '../../brain/index/store';
import { isIndexing } from '../project/indexer';
import { pricingOf } from '../llm/prices';
import { getLlmProvider } from '../llm/registry';
import type { MeetingService } from '../meeting/meeting';
import type { NotesDeps, NotesRun } from './notes';
import { getProject, indexPathFor, accountProjectOf, forgetAccountProject } from '../project/projects';
import { providerContext } from '../config/provider-context';
import { embedderWhenLoaded } from './semantic';
import { holdIndex } from './semantic-sync';
import { settings } from '../config/settings';
import type { NotesLlm } from './build/types';

/** The model call for notes from the user's settings, or null when a key, model or endpoint is missing. */
export function notesLlmFor(s: Settings, ctx: { apiKey: string | null; baseURL?: string }): NotesLlm | null {
  const provider = s.llm.provider;
  if (!isProviderId(provider)) return null;
  const model = notesModelFor(provider, s.llm.model);
  if (!model) return null;
  if (getLlmProvider(provider).needsApiKey && !ctx.apiKey) return null;
  if (usesCustomAddress(provider) && !ctx.baseURL) return null;
  return {
    provider,
    model,
    apiKey: ctx.apiKey,
    ...(ctx.baseURL ? { baseURL: ctx.baseURL } : {}),
    pricing: pricingOf(provider, model),
  };
}

/** What a test build may put in place of the real thing (services/registry.ts hands it in). An unset field means the real thing. */
export interface NotesOverrides {
  /** The model call and the agent loop of the notes build, in place of the settings' provider and the real loop. */
  notes?: { llm(provider: string): NotesLlm | null; run: NotesRun };
  /** How often a model call may be retried; unset leaves the SDK's own number. */
  maxRetries?: number;
}

/** The notes service's real dependencies, with any override a test build gives. */
export function realNotesDeps(
  shared: { meeting(): Pick<MeetingService, 'status'>; account?(): AccountReader | null },
  o: NotesOverrides = {},
): NotesDeps {
  /** The account as it reads now, or null when the account is not what the work runs on, or it cannot be read. */
  const accountStatus = async (): Promise<ServerAccountStatus | null> => {
    if (!accountAvailable() || !isAccountProviderId(settings().get().llm.provider)) return null;
    try {
      return (await shared.account?.()?.status()) ?? null;
    } catch {
      return null;
    }
  };
  return {
    project: (id) => {
      const p = getProject(id);
      return p ? { id: p.id, name: p.name } : undefined;
    },
    openStore: (id) => {
      const path = indexPathFor(id);
      if (!existsSync(path)) return null;
      try {
        return new Store(path);
      } catch {
        return null;
      }
    },
    provider: () => settings().get().llm.provider,
    llm: () => {
      const s = settings().get();
      return o.notes?.llm(s.llm.provider) ?? notesLlmFor(s, providerContext(s.llm.provider, s));
    },
    answerModel: () => settings().get().llm.model,
    hasKey: () => !!providerContext(settings().get().llm.provider, settings().get()).apiKey,
    isIndexing,
    meetingActive: () => isMeetingRunning(shared.meeting().status().state),
    plan: async () => {
      const status = await accountStatus();
      return status ? planCheckOf(status) : { kind: 'none' };
    },
    hasPlan: lastReadHadPlan,
    hasProjectPlace: (id) => accountProjectOf(id) !== null,
    forgetProjectPlace: (id) => forgetAccountProject(id),
    startRun: (kind, id) => startRun(kind, id),
    resetsAt: async () => {
      await accountStatus();
      return knownResetsAt();
    },
    maxRetries: o.maxRetries,
    embedder: embedderWhenLoaded,
    vectorSyncGuard: (id) => holdIndex(indexPathFor(id)),
    ...(o.notes ? { run: o.notes.run } : {}),
  };
}
