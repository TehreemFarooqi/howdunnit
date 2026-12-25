import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// The account provider exists only in the Store build, and the Store build offers no other: a build on the account switches the flavour on.
const flavour = vi.hoisted(() => ({ store: false }));
vi.mock('../../../../../src/shared/flavour', () => ({
  get FLAVOUR() {
    return flavour.store ? 'store' : 'github';
  },
  accountAvailable: () => flavour.store,
}));
import { buildNotes } from '../../../../../src/main/services/notes/build/orchestrator';
import type { NotesLlm } from '../../../../../src/main/services/notes/build/types';
import { extractModelFor } from '../../../../../src/shared/models';
import { codeStore, guideAgent } from '../../../../helpers/guide-agent';
import { buildDeps } from '../../../../helpers/staged-agent';

// A preparation that the provider stops says what is wrong, in words that fit the provider it ran on.

beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => undefined));
afterEach(() => {
  flavour.store = false;
  vi.restoreAllMocks();
});

const reply = (status: number, code?: string) =>
  Object.assign(new Error('provider words'), { statusCode: status, ...(code ? { data: { error: { code } } } : {}) });

async function stopped(provider: NotesLlm['provider'], model: string, err: unknown) {
  flavour.store = provider === 'howdunnit';
  const store = codeStore();
  try {
    const agent = guideAgent({
      onCall: (c) => {
        if (c.kind === 'opening') throw err;
      },
    });
    const out = await buildNotes(
      buildDeps(store, {
        run: agent.run,
        llm: () => ({ provider, model, apiKey: 'k', pricing: 'known' }),
        currentProvider: () => provider,
      }),
    );
    expect(out.reason).toBe('error');
    expect(out.message).not.toContain('provider words');
    return out.message;
  } finally {
    store.close();
  }
}

describe('the sentence of a preparation the provider stopped', () => {
  it.each<[string, unknown, RegExp]>([
    ['a refused key', reply(401), /refused the key.*may do/],
    ['no credit', reply(402), /billing.*Continue preparing/],
    ['a spending limit', reply(429, 'organization_spend_limit_exceeded'), /spending limit.*Continue preparing/],
    ['a text too large', reply(413), /too little text.*another model or provider/],
    ['a refused request', reply(400), /did not accept.*notice.*Continue preparing/],
    ['a declined reply', reply(400, 'content_policy_violation'), /declined/],
    ['too slow', reply(504), /too long three times.*Continue preparing/],
  ])('says what to do about %s', async (_name, err, words) => {
    expect(await stopped('openai', 'gpt-main', err)).toMatch(words);
  });

  it('names both models a cloud key may not use', async () => {
    const small = extractModelFor('openai', 'gpt-main')!;
    expect(small).not.toBe('gpt-main');
    const message = await stopped('openai', 'gpt-main', reply(404));
    expect(message).toContain('gpt-main');
    expect(message).toContain(small);
    expect(message).toContain('Continue preparing');
  });

  it.each<[string, unknown]>([
    ['a refused key', reply(401)],
    ['no credit', reply(402)],
    ['a refused request', reply(400)],
    ['no connection', Object.assign(new Error('x'), { code: 'ECONNREFUSED' })],
  ])('for an own address speaks of the server and the address, not of an account: %s', async (_name, err) => {
    const message = await stopped('openai-compatible', 'local-model', err);
    expect(message).toMatch(/server/);
    expect(message).toMatch(/address.*Settings|Settings.*address/);
    expect(message).not.toMatch(/account|billing/i);
    expect(message).toContain('Continue preparing');
  });

  it.each<[string, unknown]>([
    ['no connection', Object.assign(new Error('x'), { code: 'ECONNREFUSED' })],
    ['an error of no known kind', new Error('x')],
  ])('names what to press after %s', async (_name, err) => {
    expect(await stopped('openai', 'gpt-main', err)).toContain('Continue preparing');
  });

  it('tells the account that a project is too large without saying to try again', async () => {
    const message = await stopped('howdunnit', 'claude-sonnet-5-5', reply(413));
    expect(message).toMatch(/more text than Howdunnit can take/);
    expect(message).not.toMatch(/try again/i);
  });

  it('for an own address names the model and says to check the address', async () => {
    const message = await stopped('openai-compatible', 'local-model', reply(404));
    expect(message).toContain('local-model');
    expect(message).toMatch(/address.*Settings/);
  });

  it.each<[string, unknown]>([
    ['a refused request', reply(400)],
    ['a declined reply', reply(400, 'content_policy_violation')],
  ])('names no key, model or billing to the account: %s', async (_name, err) => {
    const message = await stopped('howdunnit', 'claude-sonnet-5-5', err);
    expect(message).not.toMatch(/key|model|billing|returned an error/i);
    expect(message).toContain('Continue preparing');
  });
});
