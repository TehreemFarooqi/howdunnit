import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnswerDone } from '../../../../src/shared/types';

const h = vi.hoisted(() => ({ store: true, provider: 'howdunnit', model: 'claude-sonnet-5-5' }));
vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false }, safeStorage: {} }));
vi.mock('../../../../src/shared/flavour', () => ({ FLAVOUR: 'store', accountAvailable: () => h.store }));
vi.mock('../../../../src/main/services/config/settings', () => ({
  settings: () => ({ get: () => ({ llm: { provider: h.provider, model: h.model } }) }),
}));

import { startRecording } from '../../../../src/main/services/feedback/record';
import { answerLog } from '../../../../src/main/services/feedback/answer-log';

const record = (q: string, d: AnswerDone) => startRecording(q)(d);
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
    const id = record('Where is the queue drained?', done());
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
    const id = record('Who owns billing?', done({ text: '', notFound: 'Who owns billing?' }));
    expect(answerLog.get(id!)).toMatchObject({ notFound: true, answer: '' });
  });

  it('takes the provider and model as the answer starts, not as it ends', () => {
    const finish = startRecording('q?');
    h.model = 'claude-haiku-5-5';
    expect(answerLog.get(finish(done())!)).toMatchObject({ model: 'claude-sonnet-5-5' });
    const startedOnKeys = ((h.provider = 'anthropic'), startRecording('q?'));
    h.provider = 'howdunnit';
    expect(startedOnKeys(done())).toBeNull();
  });

  it('keeps nothing with a provider that is not the account', () => {
    h.provider = 'anthropic';
    const size = answerLog.size();
    expect(record('q?', done())).toBeNull();
    expect(answerLog.size()).toBe(size);
  });

  it('keeps nothing in the GitHub build, whatever the provider says', () => {
    h.store = false;
    const size = answerLog.size();
    expect(record('q?', done())).toBeNull();
    expect(answerLog.size()).toBe(size);
  });

  it('keeps nothing for an empty question or a model name the server would refuse', () => {
    expect(record('   ', done())).toBeNull();
    h.model = 'not a model!';
    expect(record('q?', done())).toBeNull();
  });
});
