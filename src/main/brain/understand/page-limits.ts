import { MAX_BRANCH_CHARS, OFF_BRANCH_NOTE } from '../index/commit-branch';
import { REASON_CHARS, STATEMENT_CHARS, TITLE_CHARS } from '../model/decision';
import { CODE_GONE_NOTE, COMMENT_UNVERIFIED_NOTE, NOT_FOUND_NOTE } from './decisions/render';

// How long the "Why it is this way" section of a page can be. A leaf: the page's size budget (page-text) and the section's
// builder (page-why) both read it, and neither imports the other.

export const WHY_HEADING = 'Why it is this way';
/** The most records one page shows. Confirmed ones come first, so history is what drops off. */
export const MAX_WHY_RECORDS = 5;
/**
 * The most characters of one record's own words (title, statement, reason): the limits a record is stored under, which the miner's
 * instructions keep well below. A record is shown whole, so this is the longest one can be; its date, its status sentence and its note
 * are added after.
 */
export const WHY_LINE_CHARS = TITLE_CHARS + STATEMENT_CHARS + REASON_CHARS + 2;
/** The sentence that says a record was replaced by a later one. A record the code confirmed has none. */
export const REPLACED_SENTENCE = 'This was later replaced.';
const WHY_NOTES = [
  `On branch ${'x'.repeat(MAX_BRANCH_CHARS)}, ${OFF_BRANCH_NOTE}.`,
  CODE_GONE_NOTE,
  COMMENT_UNVERIFIED_NOTE,
  NOT_FOUND_NOTE,
];
const DECIDED_MAX = ' (decided 28 September 2026).'.length;
/** The most characters one paragraph of the section can have: the record's words, the bold marks, the date, the status sentence and the note. A little over, for the spaces between the words. */
export const WHY_LINE_MAX =
  WHY_LINE_CHARS + 4 + DECIDED_MAX + 1 + REPLACED_SENTENCE.length + 1 + Math.max(...WHY_NOTES.map((n) => n.length));
/** The most characters the whole section can have: the heading and the longest records, as `withWhy` joins them. */
export const WHY_SECTION_MAX = `## ${WHY_HEADING}`.length + MAX_WHY_RECORDS * (WHY_LINE_MAX + 2) + 2;
