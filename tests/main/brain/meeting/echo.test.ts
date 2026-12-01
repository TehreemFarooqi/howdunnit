import { describe, expect, it } from 'vitest';
import { isEcho } from '../../../../src/main/brain/meeting/echo';

const others = (text: string, endedAt: number | null) => [{ text, endedAt }];

describe('isEcho', () => {
  it('is true when 4 of 5 words match an others turn that ended 1.5 s earlier', () => {
    expect(
      isEcho(
        { text: 'we should retry the job', endedAt: 11_500 },
        others('so we should retry the failed job later', 10_000),
      ),
    ).toBe(true);
  });

  it('is false when the others turn ended 3.5 s earlier', () => {
    expect(
      isEcho(
        { text: 'we should retry the job', endedAt: 13_500 },
        others('so we should retry the failed job later', 10_000),
      ),
    ).toBe(false);
  });

  it('is false when only 2 of 5 words match', () => {
    expect(isEcho({ text: 'we should deploy it tonight', endedAt: 11_000 }, others('we should retry', 10_000))).toBe(
      false,
    );
  });

  it('is false for a turn under 3 words', () => {
    expect(isEcho({ text: 'retry the', endedAt: 11_000 }, others('retry the job', 10_000))).toBe(false);
  });

  it('ignores case and punctuation', () => {
    expect(
      isEcho({ text: 'We SHOULD, retry the job!', endedAt: 11_000 }, others('we should retry the job.', 10_000)),
    ).toBe(true);
  });

  it('ignores others turns that have not ended', () => {
    expect(isEcho({ text: 'we should retry the job', endedAt: 11_000 }, others('we should retry the job', null))).toBe(
      false,
    );
  });

  // Tradeoff: a bag of words with no stopword filter, so a short real reply built from words the other side just said
  // could look like an echo. Requiring a similar length keeps those replies; a real echo is near-verbatim.
  it('keeps a short question that reuses a few words of a shorter others turn', () => {
    expect(
      isEcho(
        { text: "so you're asking how indexing works?", endedAt: 11_000 },
        others('how does indexing work', 10_000),
      ),
    ).toBe(false);
  });

  it('keeps a short reply covered by a long others turn', () => {
    const long =
      'we went through the whole plan today and what that is what we do for the release is still open for the team to decide next week';
    expect(long.split(' ').length).toBeGreaterThanOrEqual(25);
    expect(isEcho({ text: 'that is what we do', endedAt: 11_000 }, others(long, 10_000))).toBe(false);
  });

  it('drops a near-verbatim echo of a 10-word turn', () => {
    expect(
      isEcho(
        { text: 'the worker claims jobs from the queue with skip locked', endedAt: 11_000 },
        others('the worker claims jobs from the queue with skip locked again', 10_000),
      ),
    ).toBe(true);
  });

  it('the window is inclusive: exactly 3000 ms is an echo, 3001 ms is not', () => {
    expect(
      isEcho({ text: 'we should retry the job', endedAt: 13_000 }, others('we should retry the job', 10_000)),
    ).toBe(true);
    expect(
      isEcho({ text: 'we should retry the job', endedAt: 13_001 }, others('we should retry the job', 10_000)),
    ).toBe(false);
  });

  it('the share is inclusive: exactly 3 of 5 words is an echo, 2 of 5 is not', () => {
    expect(
      isEcho({ text: 'we should retry tonight maybe', endedAt: 11_000 }, others('we should retry the job', 10_000)),
    ).toBe(true);
    expect(
      isEcho({ text: 'we should deploy tonight maybe', endedAt: 11_000 }, others('we should retry the job', 10_000)),
    ).toBe(false);
  });

  it('the length ratio is inclusive: exactly half the others turn is allowed, less is not', () => {
    expect(
      isEcho(
        { text: 'retry the failed job', endedAt: 11_000 },
        others('retry the failed job and then retry the failed job', 10_000),
      ),
    ).toBe(false);
    expect(
      isEcho(
        { text: 'retry the failed job', endedAt: 11_000 },
        others('retry the failed job and then wait now', 10_000),
      ),
    ).toBe(true);
  });
});
