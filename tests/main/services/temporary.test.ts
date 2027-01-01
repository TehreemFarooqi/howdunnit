import { describe, expect, it } from 'vitest';
import { CallLimit } from '../../../src/main/services/temporary';

const answer = (limit: CallLimit, times: number): void => {
  for (let i = 0; i < times; i++) limit.answered(limit.round);
};

describe('the number of calls a stage has open', () => {
  it('is halved once by a burst of trouble, and never goes below one', () => {
    const limit = new CallLimit(8);
    limit.troubled(true, limit.round);
    limit.troubled(false, limit.round);
    limit.troubled(false, limit.round);
    expect(limit.now).toBe(4);
    for (let i = 0; i < 4; i++) limit.troubled(true, limit.round);
    expect(limit.now).toBe(1);
  });

  it('goes up by one after as many answers in a row as it stands at, up to the top', () => {
    const limit = new CallLimit(4);
    limit.troubled(true, limit.round);
    answer(limit, 1);
    expect(limit.now).toBe(2);
    answer(limit, 1);
    expect(limit.now).toBe(3);
    answer(limit, 2);
    expect(limit.now).toBe(3);
    answer(limit, 1);
    expect(limit.now).toBe(4);
    answer(limit, 20);
    expect(limit.now).toBe(4);
  });

  it('starts the count over when trouble breaks the row of answers', () => {
    const limit = new CallLimit(8);
    limit.troubled(true, limit.round);
    answer(limit, 3);
    limit.troubled(false, limit.round);
    answer(limit, 3);
    expect(limit.now).toBe(4);
    answer(limit, 1);
    expect(limit.now).toBe(5);
  });

  it('does not count an answer to a call started before the last halving', () => {
    const limit = new CallLimit(2);
    const before = limit.round;
    limit.troubled(true, limit.round);
    limit.answered(before);
    expect(limit.now).toBe(1);
    limit.answered(limit.round);
    expect(limit.now).toBe(2);
  });

  it('is not halved again by a refused call of an older round', () => {
    const limit = new CallLimit(16);
    const older = limit.round;
    limit.troubled(true, older);
    expect(limit.now).toBe(8);
    limit.troubled(true, older);
    expect(limit.now).toBe(8);
  });

  it('is halved again by a slowdown on the way up, and counts from nothing', () => {
    const limit = new CallLimit(8);
    limit.troubled(true, limit.round);
    answer(limit, 4 + 5 + 3);
    expect(limit.now).toBe(6);
    limit.troubled(true, limit.round);
    expect(limit.now).toBe(3);
    answer(limit, 2);
    expect(limit.now).toBe(3);
    answer(limit, 1);
    expect(limit.now).toBe(4);
  });

  it('takes a raised top at once when it was at the old one', () => {
    const limit = new CallLimit(4);
    limit.raise(16);
    expect(limit.now).toBe(16);
    answer(limit, 100);
    expect(limit.now).toBe(16);
  });

  it('climbs to a raised top when it was below the old one', () => {
    const limit = new CallLimit(4);
    limit.troubled(true, limit.round);
    limit.raise(16);
    expect(limit.now).toBe(2);
    answer(limit, 2 + 3 + 4);
    expect(limit.now).toBe(5);
  });
});
