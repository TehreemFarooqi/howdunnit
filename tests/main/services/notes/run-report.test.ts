import { describe, expect, it } from 'vitest';
import type { BuildResult, StopReason } from '../../../../src/main/services/notes/build/types';
import { outcomeOf } from '../../../../src/main/services/notes/run-report';

const ended = (reason: StopReason, stop?: string): BuildResult =>
  ({ reason, ...(stop ? { historyStop: { code: stop, message: '' } } : {}) }) as BuildResult;

describe('the outcome a preparation reports', () => {
  it.each([
    [ended('finished'), 'done'],
    [ended('nothing-to-do'), 'done'],
    // Ready, with a few pieces of history that could not be read.
    [ended('finished', 'pieces'), 'done'],
    [ended('finished', 'network'), 'failed'],
    [ended('finished', 'meeting'), 'stopped'],
    [ended('finished', 'cancelled'), 'stopped'],
    [ended('error'), 'failed'],
    [ended('meeting'), 'stopped'],
  ])('%o is %s', (result, outcome) => expect(outcomeOf(result)).toBe(outcome));
});
