import type { PageMessageInput, WriteMessageInput } from '../../../../src/main/brain/understand/prompts';
// @ts-expect-error a stored page with no record is written anew; there is no older-layout message
export const a: PageMessageInput = { projectName: 'x', map: [], entry: 'e', olderLayout: true };
// @ts-expect-error as above, for the writing run
export const b: WriteMessageInput = { projectName: 'x', map: [], entry: 'e', notes: '', olderLayout: true };
