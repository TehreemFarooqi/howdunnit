import { existsSync } from 'node:fs';
import { fromRoot } from './paths';

/** The absolute path of a file of the built app under out/; throws when the build has not been made, so a missing build fails the test run instead of skipping it. */
export function builtFile(rel: string): string {
  const file = fromRoot('out', rel);
  if (!existsSync(file)) throw new Error(`out/${rel} is missing: run npm run build first`);
  return file;
}
