// USD per million tokens. Best-effort static table for the in-app cost
// estimate — PRs updating this file are welcome. Unknown models show token
// counts without a dollar figure.
//
// Anthropic's published prompt-caching multipliers on the base input price: a 5-minute cache write 1.25x, a 1-hour cache write 2x, a cache
// read 0.1x (platform documentation, prompt caching, "pricing").

import { isAccountProviderId, specOf } from '../../../shared/providers';
import type { Usage } from '../../../shared/types';

interface Price {
  input: number;
  output: number;
  cacheRead?: number;
  /** 5-minute cache write (Anthropic bills 1.25x input). Omit where writes are free. */
  cacheWrite?: number;
  /** One-hour cache write (Anthropic bills 2x input). Omit where writes are free. */
  cacheWrite1h?: number;
}

const PRICES: Record<string, Price> = {
  // Anthropic. Haiku 5.5 bills $0.50 / $0.05 / $2.50 above 100K-token prompts and no role sends one: the question call, decision extraction
  // (an episode is at most 24,000 characters) and the answer prompt are far below, and Haiku does not write pages. The writer of the notes is
  // Sonnet, whose price has no long-prompt tier, and its code budget is 200,000 characters (about 60,000 tokens).
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, cacheWrite1h: 0.2 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, cacheWrite1h: 4 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8 },
  // OpenAI. Above 272K input tokens the input price doubles; the largest prompt a role sends (the one a writer of the notes gets, about 60,000 tokens of
  // code plus what it reads) is far below that, so the tier is not implemented. Cache writes (30 minutes) are billed for the gpt-6.x models listed.
  'gpt-6.2-sol': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'gpt-6.1-terra': { input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25 },
  'gpt-6-luna': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  'gpt-6.1-sol': { input: 2, output: 10, cacheRead: 0.1 },
  // Gemini. The output price includes thinking tokens. gemini-4-argon is the standard price from 2026-12-01 (introductory $2 / $10 until 2026-11-30).
  'gemini-4-hydrogen': { input: 1.5, output: 7.5, cacheRead: 0.075 },
  'gemini-3.5-flash-lite': { input: 0.3, output: 2.5, cacheRead: 0.03 },
  'gemini-4-argon': { input: 4, output: 20, cacheRead: 0.2 },
};

/** inputTokens is the total prompt size, cached parts included (providers normalize to this). */
export function estimateCost(
  model: string,
  inputTokens: number,
  outputTokens: number,
  cacheReadTokens = 0,
  cacheWriteTokens = 0,
  /** The lifetime of the request's cache: '1h' bills writes at the one-hour rate, absent at the five-minute rate. */
  cacheTtl?: '1h',
): number | null {
  const p = PRICES[model];
  if (!p) return null;
  const read = p.cacheRead !== undefined ? cacheReadTokens : 0;
  const writePrice = cacheTtl === '1h' ? (p.cacheWrite1h ?? p.cacheWrite) : p.cacheWrite;
  const write = writePrice !== undefined ? cacheWriteTokens : 0;
  return (
    ((inputTokens - read - write) * p.input +
      read * (p.cacheRead ?? 0) +
      write * (writePrice ?? 0) +
      outputTokens * p.output) /
    1_000_000
  );
}

/** `included`: the Howdunnit account, which the person does not pay per call, so no dollar figure is made or shown for it. */
export type Pricing = 'known' | 'free' | 'unknown' | 'included';

/** Whether a dollar estimate is meaningful: local Ollama is free, a custom endpoint is unknown. */
export function pricingOf(provider: string, model: string): Pricing {
  if (isAccountProviderId(provider)) return 'included';
  const spec = specOf(provider);
  if (spec?.kind === 'address') return spec.pricing;
  return Object.hasOwn(PRICES, model) ? 'known' : 'unknown';
}

/**
 * The total prompt size, which is what every `inputTokens` in the app means: the uncached input plus what was read from and written to
 * the cache. Anthropic's own API reports the uncached part alone, so its stream adds the rest with this.
 */
export const totalInputTokens = (uncached: number, cacheRead: number, cacheWrite: number): number =>
  uncached + cacheRead + cacheWrite;

/** One call's usage: the counts as given (`inputTokens` is the total, cached parts included) and, when the provider's prices are known, what they cost. */
export function makeUsage(
  provider: string,
  model: string,
  counts: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number },
  opts?: { cacheTtl?: '1h' },
): Usage {
  return {
    inputTokens: counts.inputTokens,
    outputTokens: counts.outputTokens,
    cacheReadTokens: counts.cacheReadTokens,
    cacheWriteTokens: counts.cacheWriteTokens,
    // A local model costs nothing and a custom endpoint's prices are unknown: neither gets a dollar figure from a hosted price list.
    estimatedCost:
      pricingOf(provider, model) === 'known'
        ? estimateCost(
            model,
            counts.inputTokens,
            counts.outputTokens,
            counts.cacheReadTokens ?? 0,
            counts.cacheWriteTokens ?? 0,
            opts?.cacheTtl,
          )
        : null,
  };
}
