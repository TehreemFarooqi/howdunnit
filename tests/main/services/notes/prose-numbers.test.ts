import { describe, expect, it } from 'vitest';
import {
  REASON_CHARS,
  REASON_TARGET,
  STATEMENT_CHARS,
  STATEMENT_TARGET,
  TITLE_CHARS,
  TITLE_TARGET,
} from '../../../../src/main/brain/model/decision';
import { TEMPORARY_GIVE_UP_MS, TEMPORARY_GIVE_UP_TEXT, minutesText } from '../../../../src/main/services/temporary';
import { ERROR_TEXT } from '../../../../src/main/services/notes/build/orchestrator';

describe('numbers written in prose come from their constants', () => {
  it('asks for less than the caps, so a record written to the target is never cut', () => {
    expect(TITLE_TARGET).toBeLessThan(TITLE_CHARS);
    expect(STATEMENT_TARGET).toBeLessThan(STATEMENT_CHARS);
    expect(REASON_TARGET).toBeLessThan(REASON_CHARS);
  });

  it('says the give-up time from the constant', () => {
    expect(minutesText(10 * 60_000)).toBe('ten minutes');
    expect(minutesText(60_000)).toBe('one minute');
    expect(minutesText(15 * 60_000)).toBe('15 minutes');
    expect(TEMPORARY_GIVE_UP_TEXT).toBe(minutesText(TEMPORARY_GIVE_UP_MS));
  });

  it('the messages of a build that gave up on a busy provider carry the give-up time', () => {
    expect(ERROR_TEXT['rate limit']).toContain(TEMPORARY_GIVE_UP_TEXT);
    expect(ERROR_TEXT.overloaded).toContain(TEMPORARY_GIVE_UP_TEXT);
  });
});
