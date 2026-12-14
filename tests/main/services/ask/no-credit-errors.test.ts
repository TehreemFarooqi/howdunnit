import { describe, expect, it } from 'vitest';
import { classifyAgentError } from '../../../../src/main/services/llm/errors';
import { classifyError } from '../../../../src/main/services/ask/answer-runner';
import { isTemporary } from '../../../../src/main/services/temporary';

// A key with no credit left, or a provider quota used up for the day, is not a rate limit: waiting does not help, so a build
// must stop at once and say so. These are the shapes each provider's SDK throws (synthetic bodies, same fields).

const retryError = (last: unknown): Error =>
  Object.assign(new Error('Failed after 3 attempts'), { name: 'RetryError', lastError: last });

const openAiNoCredit = {
  sdk: Object.assign(new Error('429 You exceeded your current quota, please check your plan and billing details.'), {
    status: 429,
    code: 'insufficient_quota',
    type: 'insufficient_quota',
  }),
  aiSdk: Object.assign(new Error('You exceeded your current quota, please check your plan and billing details.'), {
    statusCode: 429,
    responseBody:
      '{"error":{"message":"You exceeded your current quota","type":"insufficient_quota","code":"insufficient_quota"}}',
    data: {
      error: { message: 'You exceeded your current quota', type: 'insufficient_quota', code: 'insufficient_quota' },
    },
  }),
};
const anthropicNoCredit = Object.assign(new Error('Your credit balance is too low to access the Anthropic API.'), {
  statusCode: 400,
  responseBody:
    '{"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."}}',
});
const anthropicSdkNoCredit = Object.assign(
  new Error(
    '400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}',
  ),
  {
    status: 400,
  },
);
const billing402 = Object.assign(new Error('x'), { statusCode: 402 });
const geminiPerDay = Object.assign(new Error('You exceeded your current quota.'), {
  statusCode: 429,
  responseBody:
    '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","details":[{"violations":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]}]}}',
});
const geminiPerMinute = Object.assign(new Error('You exceeded your current quota.'), {
  statusCode: 429,
  responseBody:
    '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","details":[{"violations":[{"quotaId":"GenerateRequestsPerMinutePerProjectPerModel-FreeTier"}]}]}}',
});
const openAiRateLimit = Object.assign(new Error('Rate limit reached for requests per min'), {
  statusCode: 429,
  data: { error: { code: 'rate_limit_exceeded' } },
});

describe('a key out of credit, or a quota used up for the day, during a build', () => {
  it.each([
    ['OpenAI insufficient_quota (openai SDK)', openAiNoCredit.sdk, 429],
    ['OpenAI insufficient_quota (AI SDK)', openAiNoCredit.aiSdk, 429],
    ['OpenAI insufficient_quota inside a RetryError', retryError(openAiNoCredit.aiSdk), 429],
    ['Anthropic credit balance too low (AI SDK)', anthropicNoCredit, 400],
    ['Anthropic credit balance too low (Anthropic SDK)', anthropicSdkNoCredit, 400],
    ['HTTP 402', billing402, 402],
    ['Gemini per-day quota', geminiPerDay, 429],
  ])('says no credit for %s', (_name, err, status) => {
    expect(classifyAgentError(err, 'anthropic')).toEqual({ category: 'no credit', status });
  });

  it('keeps a per-minute limit a rate limit, so the build waits and goes on', () => {
    expect(classifyAgentError(geminiPerMinute, 'anthropic').category).toBe('rate limit');
    expect(classifyAgentError(openAiRateLimit, 'anthropic').category).toBe('rate limit');
  });

  it('is not temporary: the build does not wait ten minutes for it', () => {
    expect(isTemporary('no credit')).toBe(false);
  });
});

describe('a key out of credit when answering', () => {
  it('says no credit, not rate limit', () => {
    expect(classifyError(openAiNoCredit.sdk, 'anthropic')).toEqual({ category: 'no credit', status: 429 });
    expect(classifyError(anthropicSdkNoCredit, 'anthropic')).toEqual({ category: 'no credit', status: 400 });
  });
});
