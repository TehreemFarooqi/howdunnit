import { afterEach, describe, expect, it } from 'vitest';
import { knownResetsAt, noteResetsAt } from '../../../../src/main/services/account/reset-day';

const day = '2027-03-01T00:00:00.000Z';
const before = Date.parse(day) - 1;
const after = Date.parse(day) + 1;

afterEach(() => noteResetsAt(null));

describe('the day the account starts again', () => {
  it('is not known once it has passed', () => {
    noteResetsAt(day);
    expect(knownResetsAt(before)).toBe(day);
    expect(knownResetsAt(after)).toBeNull();
  });
});
