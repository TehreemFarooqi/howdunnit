import type { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { geminiSpec } from '../../../shared/provider-specs/gemini';
import type { LlmEvent, LlmRequest, ModelInfo, StreamEnd, VerifyResult } from '../../../shared/types';
import { HOSTS, apiUrl } from './hosts';
import {
  ConnectionClosedError,
  joinSystem,
  messagesWithEvidence,
  STREAM_ENDED_EARLY,
  staticModels,
  type LlmProvider,
  type ProviderContext,
} from './provider';
import { classifyVerifyError, logListFailure, logListStatus, verifyByGet } from './verify-http';

const STATIC_MODELS: ModelInfo[] = staticModels('gemini', [
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (fast/cheap)' },
]);

/** The host is fixed: GOOGLE_GEMINI_BASE_URL in the environment must not redirect the key. The SDK is loaded here, on first use. */
export async function createGeminiClient(apiKey: string): Promise<GoogleGenAI> {
  const { GoogleGenAI: Sdk } = await import('@google/genai');
  return new Sdk({ apiKey, vertexai: false, httpOptions: { baseUrl: HOSTS.gemini } });
}

/*
 * Gemini thinking level at answer time, by the same rule (Google's thinking guide): Gemini 4 models take LOW,
 * MEDIUM, HIGH (default) and XHIGH; MINIMAL and a thinking budget are rejected with a 400, and thinking cannot be turned off, so
 * they get LOW. Gemini 3.x Flash-Lite already defaults to MINIMAL, its lowest, so it gets no setting; nor does any other model.
 *   https://aistudio.google.com/docs/thinking
 *   https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/thinking
 */
export function geminiThinkingLevel(model: string): 'LOW' | undefined {
  return /^gemini-4-/.test(model) ? 'LOW' : undefined;
}

// A header, not the address: addresses are what proxies and logs write down.
const keyHeader = (apiKey: string): Record<string, string> => ({ 'x-goog-api-key': apiKey });

/** Finish reasons that mean Gemini declined or filtered the answer: its safety, copyright, blocklist, personal-data, language and unspecified-cause stops. */
export const GEMINI_REFUSED = new Set([
  'SAFETY',
  'RECITATION',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
  'IMAGE_SAFETY',
  'IMAGE_PROHIBITED_CONTENT',
  'LANGUAGE',
  'OTHER',
]);

/**
 * How a Gemini answer ended, from the last `finishReason`: `STOP` is normal, `MAX_TOKENS` the token limit, the block reasons a refusal.
 * Any other value (a tool-call stop, an unspecified reason, one added later) is not a clear normal end, so it is `length`.
 */
export function geminiEnd(finishReason: string): StreamEnd {
  if (finishReason === 'STOP') return 'complete';
  if (GEMINI_REFUSED.has(finishReason)) return 'refused';
  return 'length';
}

export const geminiProvider: LlmProvider<typeof geminiSpec.id> = {
  id: geminiSpec.id,
  displayName: geminiSpec.displayName,
  needsApiKey: true,
  capabilities: {
    nativeCitations: false,
    promptCaching: false,
    streaming: true,
    toolUse: true,
    strictTools: false,
    cachedAgentSteps: false,
    storeOptOut: false,
    promptChars: 1_000_000,
  },

  async listModels(ctx) {
    if (!ctx.apiKey) return STATIC_MODELS;
    try {
      const res = await fetch(apiUrl('gemini', '/models?pageSize=50'), { headers: keyHeader(ctx.apiKey) });
      if (!res.ok) {
        logListStatus(geminiSpec.id, res.status);
        return STATIC_MODELS;
      }
      const body = (await res.json()) as {
        models?: { name: string; displayName?: string; supportedGenerationMethods?: string[] }[];
      };
      const models = (body.models ?? [])
        .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
        .map((m) => ({ id: m.name.replace(/^models\//, ''), label: m.displayName }));
      return models.length ? models : STATIC_MODELS;
    } catch (err) {
      logListFailure(geminiSpec.id, err);
      return STATIC_MODELS;
    }
  },

  async verify(ctx): Promise<VerifyResult> {
    return verifyByGet({
      url: apiUrl('gemini', '/models?pageSize=1'),
      headers: keyHeader(ctx.apiKey ?? ''),
      hasKey: !!ctx.apiKey,
      // Google answers a bad key with 400 as well as 403.
      statusMessage: (status) => classifyVerifyError({ status: status === 400 ? 403 : status }),
      networkMessage: classifyVerifyError,
    });
  },

  async *stream(req: LlmRequest, ctx: ProviderContext): AsyncIterable<LlmEvent> {
    const ai = await createGeminiClient(ctx.apiKey ?? '');
    const level = geminiThinkingLevel(req.model);
    const stream = await ai.models.generateContentStream({
      model: req.model,
      contents: messagesWithEvidence(req).map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      config: {
        systemInstruction: joinSystem(req),
        maxOutputTokens: req.maxTokens,
        abortSignal: ctx.signal,
        ...(level ? { thinkingConfig: { thinkingLevel: level as ThinkingLevel } } : {}),
      },
    });

    let inputTokens = 0;
    let outputTokens = 0;
    let finishReason: string | null = null;
    for await (const chunk of stream) {
      // A prompt Gemini refuses comes back with no candidate at all, only a block reason: it is the provider's answer, not a dropped stream,
      // so it ends like any other refusal. The reason the provider gave is not carried.
      if (chunk.promptFeedback?.blockReason) {
        yield { type: 'done', end: 'refused' };
        return;
      }
      finishReason = chunk.candidates?.[0]?.finishReason ?? finishReason;
      const text = chunk.text;
      if (text) yield { type: 'delta', text };
      if (chunk.usageMetadata) {
        inputTokens = chunk.usageMetadata.promptTokenCount ?? 0;
        // Thinking tokens are billed as output, so the spend counts them too.
        outputTokens = (chunk.usageMetadata.candidatesTokenCount ?? 0) + (chunk.usageMetadata.thoughtsTokenCount ?? 0);
      }
    }
    // The SDK ends iteration normally when the connection drops, so only a finish reason shows the answer is whole.
    if (finishReason === null) throw new ConnectionClosedError(STREAM_ENDED_EARLY);
    yield { type: 'usage', inputTokens, outputTokens };
    yield { type: 'done', end: geminiEnd(finishReason) };
  },
};
