import { describe, expect, it } from 'vitest';
import { ANSWER_LOG_SIZE, createAnswerLog } from '../../../../src/main/services/feedback/answer-log';

const entry = (n: number) => ({
  question: `question ${n}`,
  answer: `answer ${n}`,
  notFound: false,
  model: 'claude-sonnet-5-5',
  answeredAt: 1_000 + n,
});

describe('the answer log', () => {
  it('gives each answer its own lower-case UUID and finds it again with what was recorded', () => {
    const log = createAnswerLog();
    const a = log.record(entry(1));
    const b = log.record(entry(2));
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(b).not.toBe(a);
    expect(log.get(a)).toEqual({ id: a, ...entry(1) });
    expect(log.get(b)).toEqual({ id: b, ...entry(2) });
  });

  it('keeps the last 50 and drops the oldest first', () => {
    const log = createAnswerLog();
    const ids = Array.from({ length: ANSWER_LOG_SIZE + 3 }, (_, n) => log.record(entry(n)));
    expect(ANSWER_LOG_SIZE).toBe(50);
    expect(log.size()).toBe(50);
    for (const id of ids.slice(0, 3)) expect(log.get(id)).toBeUndefined();
    for (const id of ids.slice(3)) expect(log.get(id)).toBeDefined();
  });

  it('does not know an id it never issued', () => {
    expect(createAnswerLog().get('00000000-0000-4000-8000-000000000000')).toBeUndefined();
  });

  it('forgets everything when cleared', () => {
    const log = createAnswerLog();
    const id = log.record(entry(1));
    log.clear();
    expect(log.get(id)).toBeUndefined();
    expect(log.size()).toBe(0);
  });
});
