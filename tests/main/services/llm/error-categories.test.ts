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
/** A reply whose body is not the usual error object. */
const flat = (status: number, body: unknown, message = 'refused') =>
  Object.assign(new Error(message), { statusCode: status, responseBody: JSON.stringify(body) });
/** Project code that a server may send back with its refusal. */
const ECHO = "if err.code == 'content_filter': raise  # insufficient_quota PerDay prompt is too long";

const CASES: Array<[string, unknown, string]> = [
  ['a body whose error is the sentence', flat(400, { error: 'prompt is too long: 210000 tokens' }), 'too large'],
  [
    'a body whose detail is the sentence',
    flat(400, { detail: "This model's maximum context length is 4096" }),
    'too large',
  ],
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
  ['OpenAI, a model the project may not use', code(403, 'model_not_found'), 'model'],
  [
    'Claude spending limit of a workspace',
    said(400, 'You have reached your specified workspace API usage limits. You will regain access on 2030-01-01.'),
    'spend limit',
  ],
  ['Claude blocked output', said(400, 'Output blocked by content filtering policy'), 'declined'],
  [
    'Claude, input and reply over the context',
    said(400, 'input length and `max_tokens` exceed context limit: 180000 + 48000 > 200000'),
    'too large',
  ],
  [
    'Gemini token count',
    said(400, 'The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).'),
    'too large',
  ],
  [
    'vLLM context length, a body without an error object',
    flat(400, { object: 'error', message: "This model's maximum context length is 32768 tokens.", code: 400 }),
    'too large',
  ],
  ['llama.cpp context', reply(400, { code: 400, type: 'exceed_context_size_error' }), 'too large'],
  [
    'a Google quota for the day, a body in a list',
    flat(429, [{ error: { details: [{ violations: [{ quotaId: 'RequestsPerDayPerProject' }] }] } }]),
    'no credit',
  ],
  ['a day word outside a quota id', said(429, 'PerDay'), 'rate limit'],
  [
    'a filter named by the server a gateway calls',
    reply(400, { message: 'Provider returned error', metadata: { raw: '{"error":{"code":"content_filter"}}' } }),
    'declined',
  ],
  [
    'a quota only quoted inside a gateway message',
    said(429, "RateLimitError - {'code': 'insufficient_quota'}"),
    'rate limit',
  ],
  [
    'a 422 that sends the request back',
    flat(422, { detail: [{ msg: 'Extra inputs are not permitted', input: ECHO }] }),
    'request refused',
  ],
  ['a message that quotes the request', said(400, `extra_forbidden: ${ECHO}`), 'request refused'],
  [
    'a rate limit beside filter results',
    flat(429, { error: { message: 'busy', code: '429' }, prompt_filter_results: [{ content_filter_results: {} }] }),
    'rate limit',
  ],
  ['a word about a network in a refusal', said(400, 'unknown field network_mode'), 'request refused'],
  [
    'an unreadable reply that names filter results',
    flat(200, { choices: 'x', prompt_filter_results: [{ content_filter_results: {} }] }),
    'provider error',
  ],
  [
    'a failed response in a stream',
    { type: 'response.failed', response: { error: { code: 'invalid_prompt', message: 'flagged' } } },
    'declined',
  ],
  [
    'Claude overloaded inside a stream',
    Object.assign(new Error('{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'), {
      error: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } },
    }),
    'overloaded',
  ],
  ['Claude internal error inside a stream', Object.assign(new Error('stream'), { type: 'api_error' }), 'overloaded'],
  [
    'a status before the body in the message',
    new Error('400 {"error":{"message":"Your credit balance is too low to access the API."}}'),
    'no credit',
  ],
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

describe('a fault of the app itself and one of the provider', () => {
  const named = (name: string, over: Record<string, unknown> = {}): Error =>
    Object.assign(new Error('x'), { name, ...over });
  it.each<[string, unknown, string]>([
    ['a TypeError', new TypeError('Cannot read properties of undefined'), 'app error'],
    ['a RangeError', new RangeError('Invalid array length'), 'app error'],
    ['a ReferenceError', new ReferenceError('x is not defined'), 'app error'],
    ['a SQLite error', named('Error', { code: 'ERR_SQLITE_ERROR' }), 'app error'],
    ['a lost connection, which fetch throws as a TypeError', new TypeError('fetch failed'), 'network'],
    ['a connection that broke under a reply', new TypeError('terminated'), 'network'],
    ['an error of the AI SDK with no status', named('AI_InvalidResponseDataError'), 'provider error'],
    ['a TypeError the AI SDK wraps', named('AI_APICallError', { cause: new TypeError('x') }), 'provider error'],
    ['a TypeError with a status', Object.assign(new TypeError('x'), { statusCode: 418 }), 'request refused'],
    ['a TypeError with a provider body', Object.assign(new TypeError('x'), { responseBody: '{}' }), 'provider error'],
    ['any other error', new Error('something'), 'provider error'],
  ])('tells them apart: %s', (_name, err, category) => {
    expect(classifyAgentError(err, 'anthropic').category).toBe(category);
  });
});

describe('a fault that names what the person can mend', () => {
  /** What the platform itself throws while a request is built, as the client libraries pass it on. */
  const thrownBy = (fn: () => unknown): unknown => {
    try {
      fn();
    } catch (err) {
      return err;
    }
    throw new Error('nothing was thrown');
  };
  it.each(['k\nx', 'k\u2026x', 'network\0'])('takes a key no header may hold for a refused key: %j', (key) => {
    const err = thrownBy(() => new Headers({ 'x-api-key': key }));
    expect(classifyAgentError(err, 'anthropic').category).toBe('auth');
    expect(classifyAgentError(err, 'howdunnit').category).toBe('account:not_signed_in');
  });

  it('tells a full disk from a fault of its own', () => {
    const full = Object.assign(new Error('database or disk is full'), { code: 'ERR_SQLITE_ERROR', errcode: 13 });
    expect(classifyAgentError(full, 'anthropic').category).toBe('disk full');
  });
});
