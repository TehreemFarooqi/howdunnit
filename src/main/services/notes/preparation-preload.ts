import { preloadRedaction } from '../../brain/index/redact';
import { preloadAgentLibraries } from '../llm/ai-sdk';

// Only preparation (and indexing's secret scan) uses the AI SDK and secretlint, so the app does not load them at startup. After the main
// window has shown, this loads them in the background so the first Prepare press does not wait for them. It is a local module load: no
// network, no model call, no project data.

export interface PreloadSteps {
  agent(): Promise<void>;
  redaction(): Promise<void>;
}

const REAL: PreloadSteps = { agent: preloadAgentLibraries, redaction: preloadRedaction };

/**
 * Starts both loads and resolves when they have settled, with whether both worked. It never rejects: a failure here is ignored, because
 * the run that needs the packages loads them itself and reports the failure then.
 */
export async function preloadPreparation(steps: PreloadSteps = REAL): Promise<boolean> {
  const results = await Promise.allSettled([steps.agent(), steps.redaction()]);
  return results.every((r) => r.status === 'fulfilled');
}
