import { afterAll } from 'vitest';
import { tempDir, removeTempDirs } from '../helpers/temp';

// Vitest would otherwise construct CursorSource against the real user folder once Cursor is a default
// history source. This folder is empty. Cursor-specific tests pass their own fixture directory.
process.env.HOWDUNNIT_CURSOR_DIR = tempDir('hdn-cursor-user-');

afterAll(removeTempDirs);
