// What the project notes treat as not the system itself. One rule, used by the map, the ownership of files, the code handed to a writer, the
// call walk and the dependency table.

// Folders that hold tests, and folders that hold what is not the system itself: examples, samples, demos, test utilities and helpers,
// fixtures and test data. One rule for all of them, in any language: such files are indexed and can be searched, but a writer is never
// handed one as part of a functionality and none is a functionality of its own.
const TEST_DIR =
  /(^|\/)(tests?|__tests__|specs?|e2e[-_]?tests?|e2e|integration[-_]?tests?|examples?|samples?|demos?|fixtures?|testdata|testfixtures|test[-_]?(utils?|helpers?))\//i;
const TEST_FILE = /(\.(test|spec)\.[a-z0-9]+$)|(_test\.[a-z0-9]+$)|((^|\/)test_[^/]*\.py$)/i;

/** True for a test file, a file inside a test folder, or a file inside a folder of examples, samples, demos, test utilities or fixtures. */
export function isTestPath(rel: string): boolean {
  const norm = rel.replace(/\\/g, '/');
  return TEST_DIR.test(norm) || TEST_FILE.test(norm);
}

/** The folder part of a project-relative path with forward slashes; empty for a file in the project root. */
export const dirOf = (rel: string): string => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
