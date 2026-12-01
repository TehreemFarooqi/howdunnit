import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The repository root, whichever folder the test sits in. */
export const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** A path under the root, from forward-slash parts: fromRoot('src/renderer/app/app.css'). */
export const fromRoot = (...parts: string[]): string => join(ROOT, ...parts);
