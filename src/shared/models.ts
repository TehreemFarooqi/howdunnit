// The model of each role for each provider, read from the provider specs (src/shared/provider-specs/), which are the one place a model id is written.
import { CLOUD_PROVIDER_IDS, DEFAULT_PROVIDER, hostedSpec, specOf, type CloudProviderId } from './providers';
import type { RoleModels } from './provider-specs/types';

/** One table over the hosted providers: each provider's entry is what `pick` reads from its spec. */
function tableOf<T>(pick: (spec: ReturnType<typeof hostedSpec>) => T): Readonly<Record<CloudProviderId, T>> {
  return Object.fromEntries(CLOUD_PROVIDER_IDS.map((id) => [id, pick(hostedSpec(id))])) as Record<CloudProviderId, T>;
}

export const ROLE_MODELS = {
  answer: hostedSpec(DEFAULT_PROVIDER).models.answer,
  /** The question call of a meeting: one small, fast call per heard turn. */
  question: hostedSpec(DEFAULT_PROVIDER).models.question,
} as const satisfies Partial<RoleModels>;

export type ModelRole = keyof typeof ROLE_MODELS;

/**
 * The model a provider starts with for the answer role when the user picks it. Providers the user
 * points at their own server (ollama, openai-compatible) have no default: the user chooses the model.
 */
export const DEFAULT_ANSWER_MODELS: Readonly<Record<CloudProviderId, string>> = tableOf((s) => s.models.answer);

/**
 * The model of the question call for each cloud provider: small and fast. Ollama and an OpenAI-compatible endpoint are not listed and
 * use the user's model; no id is made up for them.
 */
export const DEFAULT_QUESTION_MODELS: Readonly<Record<CloudProviderId, string>> = tableOf((s) => s.models.question);

/** The role models of a provider with a table (a keyed cloud provider or the account provider); null for an address provider. */
export function roleModelsOf(provider: string): RoleModels | null {
  const spec = specOf(provider);
  return spec && (spec.kind === 'hosted' || spec.kind === 'account') ? spec.models : null;
}

/** The answer model a provider starts with, or null for one without a default (ollama, openai-compatible). */
export const defaultAnswerModel = (provider: string): string | null => roleModelsOf(provider)?.answer ?? null;

/** The model for the question call: the provider's entry in the table, else the answer model (null when there is none). There is no setting for it. */
export function questionModelFor(provider: string, answerModel: string): string | null {
  const m = roleModelsOf(provider);
  if (m) return m.question;
  return answerModel.trim() === '' ? null : answerModel;
}

/**
 * The model to store for a provider: the one given, or, when it is empty and the provider has a default answer model, that default.
 * After this an empty model exists only for a provider with no default (Ollama, an OpenAI-compatible address).
 * The account provider serves only the models of its own table, so a stored model outside it (one left from another provider's
 * choice) becomes its answer model, and never reaches the account's server.
 */
export function storedModel(provider: string, model: string): string {
  const spec = specOf(provider);
  if (spec?.kind === 'account') {
    return (Object.values(spec.models) as string[]).includes(model) ? model : spec.models.answer;
  }
  if (model.trim() !== '') return model;
  return roleModelsOf(provider)?.answer ?? '';
}

/*
 * Role models per cloud provider. The writer of the notes is the capable model: its work decides what goes into the notes.
 * Answers use a mid model. The question call and decision extraction use a small, fast one (EXTRACT_MODELS below and
 * DEFAULT_QUESTION_MODELS above). Ollama and an OpenAI-compatible endpoint use the user's model for every role.
 *   anthropic: claude-sonnet-5-5 writes and answers; claude-haiku-5-5 is small.
 *   openai: gpt-6.2-sol writes ($2 in / $0.10 cached / $10 out), gpt-6.1-terra answers ($1 / $0.05 / $5), gpt-6-luna is small
 *     ($0.10 / $0.01 / $0.50). All gpt-6.x models list function calling.
 *     https://developers.openai.com/api/docs/pricing , https://developers.openai.com/api/docs/models
 *   gemini: gemini-4-hydrogen writes and answers ($1.50 / $0.075 / $7.50; function calling and structured outputs stated),
 *     gemini-3.5-flash-lite is small ($0.30 / $0.03 / $2.50). https://aistudio.google.com/docs/pricing
 * Live runs on each provider are listed in docs/experiments.md.
 */
export const NOTES_MODELS: Readonly<Record<CloudProviderId, string>> = tableOf((s) => s.models.notes);

/** The model that writes notes for this provider: the table for cloud providers, the user's model for local ones. Null when none is set. */
export function notesModelFor(provider: string, userModel: string): string | null {
  const m = roleModelsOf(provider);
  if (m) return m.notes;
  return userModel.trim() === '' ? null : userModel;
}

/** Decision extraction (history mining) model per cloud provider: the same small model as the question call. */
export const EXTRACT_MODELS: Readonly<Record<CloudProviderId, string>> = tableOf((s) => s.models.extract);

/** The model that mines decisions from history: the table for cloud providers, the user's model for local ones. Null when none is set. */
export function extractModelFor(provider: string, userModel: string): string | null {
  const m = roleModelsOf(provider);
  if (m) return m.extract;
  return userModel.trim() === '' ? null : userModel;
}
