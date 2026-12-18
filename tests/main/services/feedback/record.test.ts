import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnswerDone } from '../../../../src/shared/types';

const h = vi.hoisted(() => ({ store: true, provider: 'howdunnit', model: 'claude-sonnet-5-5' }));
vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false }, safeStorage: {} }));
vi.mock('../../../../src/shared/flavour', () => ({ FLAVOUR: 'store', accountAvailable: () => h.store }));
vi.mock('../../../../src/main/services/config/settings', () => ({
  settings: () => ({ get: () => ({ llm: { provider: h.provider, model: h.model } }) }),
}));

import { recordAnswer } from '../../../../src/main/services/feedback/record';
import { answerLog } from '../../../../src/main/services/feedback/answer-log';

const done = (over: Partial<AnswerDone> = {}): AnswerDone => ({
  usage: null,
  text: 'It is drained in the worker loop.',
  notFound: null,
  references: [],
  cutShort: false,
  ...over,
});

beforeEach(() => {
  h.store = true;
  h.provider = 'howdunnit';
  h.model = 'claude-sonnet-5-5';
});

describe('keeping a finished answer so it can be rated', () => {
  it('keeps the question, the text, the model and the time, and returns the log id, in the Store build with the account', () => {
    const before = Date.now();
    const id = recordAnswer('Where is the queue drained?', done());
    const kept = answerLog.get(id!)!;
    expect(kept).toMatchObject({
      id,
      question: 'Where is the queue drained?',
      answer: 'It is drained in the worker loop.',
      notFound: false,
      model: 'claude-sonnet-5-5',
    });
    expect(kept.answeredAt).toBeGreaterThanOrEqual(before);
    expect(kept.answeredAt).toBeLessThanOrEqual(Date.now());
  });

  it('marks a not-found answer, whose text is empty', () => {
    const id = recordAnswer('Who owns billing?', done({ text: '', notFound: 'Who owns billing?' }));
    expect(answerLog.get(id!)).toMatchObject({ notFound: true, answer: '' });
  });

  it('keeps nothing with a provider that is not the account', () => {
    h.provider = 'anthropic';
    const size = answerLog.size();
    expect(recordAnswer('q?', done())).toBeNull();
    expect(answerLog.size()).toBe(size);
  });

  it('keeps nothing in the GitHub build, whatever the provider says', () => {
    h.store = false;
    const size = answerLog.size();
    expect(recordAnswer('q?', done())).toBeNull();
    expect(answerLog.size()).toBe(size);
  });

  it('keeps nothing for an empty question or a model name the server would refuse', () => {
    expect(recordAnswer('   ', done())).toBeNull();
    h.model = 'not a model!';
    expect(recordAnswer('q?', done())).toBeNull();
  });
});
