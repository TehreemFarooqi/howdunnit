import { getLlmProvider } from '../llm/registry';

/** The name to show for a provider id: its display name, or the id when it is not known. */
export function providerDisplayName(id: string): string {
  try {
    return getLlmProvider(id).displayName;
  } catch {
    return id;
  }
}

/** The one sentence for "no model is chosen for this provider". `NotesService.llmGap()` and the answer path both use it. */
export function modelNeededSentence(providerName: string): string {
  return `Choose a model for ${providerName} first.`;
}
