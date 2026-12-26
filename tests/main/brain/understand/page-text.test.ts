import { describe, expect, it } from 'vitest';
import { PAGE_CHARS, ceilingOf, PAGE_LIMIT, maxPageChars } from '../../../../src/main/brain/understand/page-text';

describe('the page limit', () => {
  it('is computed from the field ceilings: a multiple of 500 just above the largest page', () => {
    expect(PAGE_LIMIT % 500).toBe(0);
    expect(PAGE_LIMIT).toBeGreaterThanOrEqual(maxPageChars());
    expect(PAGE_LIMIT).toBeLessThan(maxPageChars() + 500);
    expect(maxPageChars()).toBeGreaterThan(ceilingOf(PAGE_CHARS.lead) + 4 * ceilingOf(PAGE_CHARS.section));
  });
});
