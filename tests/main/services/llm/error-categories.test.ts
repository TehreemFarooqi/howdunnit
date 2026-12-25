import { describe, expect, it } from 'vitest';
import { classifyAgentError } from '../../../../src/main/services/llm/errors';
import { AnswerRefusedError } from '../../../../src/main/services/llm/provider';
import { isTemporary } from '../../../../src/main/services/temporary';

// What each documented provider reply is taken to be. The shapes are what the AI SDK throws (synthetic bodies): a status, the
// parsed body in `data` and its text in `responseBody`.

const reply = (status: number, error: Record<string, unknown>, message = 'refused') =>
  Object.assign(new Error(message), {
    name: 'AI_APICallError',
    statusCode: status,
    responseBody: JSON.stringify({ error }),
    data: { error },
  });
const code = (status: number, value: string | null) => reply(status, { code: value, type: 'invalid_request_error' });
const said = (status: number, message: string) => reply(status, { type: 'invalid_request_error', message }, message);

const CASES: Array<[string, unknown, string]> = [
  ['a Google key that is not valid', reply(400, { details: [{ reason: 'API_KEY_INVALID' }] }), 'auth'],
  ['OpenAI credit used up', code(429, 'credit_balance_exhausted'), 'no credit'],
  ['Google billing or country', reply(400, { status: 'FAILED_PRECONDITION' }), 'no credit'],
  ['OpenAI organization spending limit', code(429, 'organization_spend_limit_exceeded'), 'spend limit'],
  ['OpenAI project spending limit', code(429, 'project_spend_limit_exceeded'), 'spend limit'],
  ['OpenAI key spending limit', code(429, 'api_key_spend_limit_exceeded'), 'spend limit'],
  ['OpenAI usage limit', code(429, 'organization_usage_limit_exceeded'), 'spend limit'],
  [
    'Claude spending limit of the account',
    reply(429, { type: 'rate_limit_error', details: { error_code: 'enforced_spend_limit_reached' } }),
    'spend limit',
  ],
  [
    'Claude spending limit the customer set',
    said(400, 'You have reached your specified API usage limits. You will regain access on 2030-01-01.'),
    'spend limit',
  ],
  ['a model that is not there', code(404, 'model_not_found'), 'model'],
  ['any 404', code(404, null), 'model'],
  ['model_not_found with another status', code(400, 'model_not_found'), 'model'],
  [
    'Claude data retention',
    said(400, 'In order to access this model, your organization or workspace must have data retention enabled.'),
    'model',
  ],
  ['413', code(413, null), 'too large'],
  ['OpenAI context length', code(400, 'context_length_exceeded'), 'too large'],
  ['Claude prompt length', said(400, 'prompt is too long: 250000 tokens > 200000 maximum'), 'too large'],
  ['another 400', code(400, 'unsupported_parameter'), 'request refused'],
  ['a 422', code(422, null), 'request refused'],
  ['OpenAI content policy', code(400, 'content_policy_violation'), 'declined'],
  ['OpenAI invalid prompt', code(400, 'invalid_prompt'), 'declined'],
  ['a compatible server filter', code(400, 'content_filter'), 'declined'],
  ['OpenAI misalignment policy', code(403, 'misalignment_policy_violation'), 'declined'],
  ['a reply that was filtered', new AnswerRefusedError('The provider declined'), 'declined'],
  ['a rate limit', code(429, 'rate_limit_exceeded'), 'rate limit'],
  ['an internal error', code(500, null), 'overloaded'],
  ['nothing known', new Error('something'), 'provider error'],
];

describe('what a provider reply is taken to be', () => {
  it.each(CASES)('%s', (_name, err, category) => {
    expect(classifyAgentError(err, 'openai').category).toBe(category);
  });

  it('waits for none of the new kinds', () => {
    for (const c of ['spend limit', 'model', 'too large', 'request refused', 'declined'])
      expect(isTemporary(c)).toBe(false);
  });

  it('keeps the status beside the category, and nothing of the reply', () => {
    expect(classifyAgentError(said(400, 'prompt is too long: secret-words'), 'anthropic')).toEqual({
      category: 'too large',
      status: 400,
    });
  });

  it.each<[string, unknown, string]>([
    ['declined', new AnswerRefusedError('x'), 'declined'],
    ['too large', code(413, null), 'too large'],
    ['request refused', code(400, 'x'), 'request refused'],
    ['a 404', code(404, 'model_not_found'), 'request refused'],
    ['a spending limit', code(429, 'organization_spend_limit_exceeded'), 'rate limit'],
    ['a credit word', code(400, 'credit_balance_exhausted'), 'request refused'],
    ['a Google key word', reply(400, { details: [{ reason: 'API_KEY_INVALID' }] }), 'request refused'],
  ])('reads through the account only what its server can mean: %s', (_name, err, category) => {
    expect(classifyAgentError(err, 'howdunnit').category).toBe(category);
  });
});
