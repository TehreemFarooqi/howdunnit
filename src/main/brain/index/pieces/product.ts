import type { PieceKind } from '../../model/piece';
import type { FileRole } from '../facts';
import { WHOLE_READ_MAX } from '../file-policy';

// Which files of a project are cut into pieces, told apart by rules on the name and the first lines, never by project names.
// The path and content rules of the index (file-policy.ts, path-policy.ts) have already left out secrets, dependencies and the like.

/** A file above the size read whole gives no pieces; a test file is only counted in, so its limit is lower. */
const MAX_TEST_BYTES = 400_000;

const TEST_PLACE =
  /(^|\/)(tests?|e2e|testdata|test-data|integrationtest|testutils?|SharedTestUtils|__tests__|mocks?|fixtures?|testFixtures)(\/|$)|_test\.(go|py)$|\.(test|spec)\.[jt]sx?$|_spec\.rb$|(^|\/)(test_[^/]*|conftest)\.py$/i;
// Capital T only: "latest/" and "attest.java" are not tests.
const TEST_NAME = /(^|\/)[a-zA-Z]+Test(\/|$)|Tests?\.(swift|kt|java|cs|php)$/;
const TEST_EXT = /\.(go|swift|kts?|java|py|[jt]sx?|cs|rb|php|rs|exs?|ya?ml|json|toml|sh|mod)$/i;

// Dependencies, lock files, generated and minified files never get this far (file-policy.ts). What is left to leave out
// here are files that say nothing about what the project does: licences and repository bookkeeping, bare data, and API schemas.
const BOILERPLATE = /(^|\/)(gradle\.lockfile|LICENSE[^/]*|CODEOWNERS|\.git[^/]*|\.editorconfig)$/i;
const DATA =
  /\.(csv|tsv|jsonl|ndjson|parquet|svg|plist|entitlements|pbxproj|xcscheme|snap|lock|po|pot|ttf|sum|html|png|jpg|ico)$/i;
/** API schemas: long lists of fields written by tools. */
const SCHEMA =
  // eslint-disable-next-line regexp/no-super-linear-move -- Tried on the first 3,000 characters: under 20 ms at worst.
  /^\s*kind:\s*(CustomResourceDefinition|ClusterServiceVersion)\s*$|^(openapi|swagger):|^\s*\{[\s\S]{0,200}?"(openapi|swagger)"\s*:/m;
// Change logs describe what was, so they would answer a question about now with the past. Those written as documents are
// not read at all; these are the folders that keep one settings file per change.
const CHANGE_LOG = /(^|\/)(\.chloggen|\.changeset|changelog\.d|changelogs)\//i;

export const isTestFile = (rel: string): boolean => TEST_PLACE.test(rel) || TEST_NAME.test(rel);

export const isChangeLog = (rel: string): boolean => CHANGE_LOG.test(rel);

/** The kind of pieces a file gives, or null when it gives none. `text` is the file's redacted text. */
export function pieceKind(rel: string, role: FileRole, text: string): PieceKind | null {
  if (BOILERPLATE.test(rel) || DATA.test(rel) || isChangeLog(rel)) return null;
  const test = isTestFile(rel);
  if (Buffer.byteLength(text) > (test ? MAX_TEST_BYTES : WHOLE_READ_MAX)) return null;
  if (test && !TEST_EXT.test(rel)) return null;
  if (text.slice(0, 2000).includes('\0')) return null;
  if (SCHEMA.test(text.slice(0, 3000))) return null;
  if (test) return 'test';
  return role === 'code' ? 'code' : 'config';
}
