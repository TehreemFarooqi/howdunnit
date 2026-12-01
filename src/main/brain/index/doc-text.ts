/**
 * The text of the documents that models read and the index searches is stored exactly as written here, so each format has one
 * writer and the one reader that undoes it, side by side. The commit head line lives in `commit-branch.ts`.
 */

/** A memory note's chunk, with the note's name on the first line so a hit says where it came from. */
export const memoryNoteText = (name: string, chunk: string): string => `Memory note ${name}:\n${chunk}`;
/** The chunk `memoryNoteText` wrapped. */
export const memoryNoteBody = (text: string): string => text.replace(/^Memory note [^\n]*:\n/, '');

export const TITLE_LOCATOR_SUFFIX = '#title';
/** The SQL pattern for the locator of a session's title document. */
export const TITLE_LOCATOR_LIKE = `%${TITLE_LOCATOR_SUFFIX}`;
/** A session's title document: its locator under the session's prefix, and its text. */
export const sessionTitleDoc = (prefix: string, title: string): { locator: string; text: string } => ({
  locator: `${prefix}${TITLE_LOCATOR_SUFFIX}`,
  text: `Session: ${title}`,
});
/** The title `sessionTitleDoc` wrote. */
export const sessionTitleOf = (text: string): string => text.replace(/^Session:\s*/, '');
