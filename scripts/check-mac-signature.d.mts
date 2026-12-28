// Types for check-mac-signature.mjs, which tests import; keep in step with that file.
/** What is wrong with a signature as `codesign --display --verbose=4` describes it. */
export function signatureProblems(text: string, expected: { team: string; app: boolean }): string[];
/**
 * What is wrong with the entitlements as `codesign --display --entitlements - --xml` prints them. With `all` false
 * the release entitlements may be absent.
 */
export function entitlementProblems(xml: string, options?: { all?: boolean }): string[];
/** What is wrong with what `spctl --assess --verbose=2` said; `ok` is whether it exited 0. */
export function spctlProblems(result: { ok: boolean; text: string }): string[];
export function parseArgs(argv: readonly string[]): {
  team: string;
  dmg: string;
  zip: string;
  report?: string;
  commit?: string;
};
export type Run = (command: string, args: string[]) => { ok: boolean; stdout: string; stderr: string };
export type Report = {
  version: string;
  team: string;
  notarized: true;
  files: { name: string; size: number; sha256: string }[];
};
/** Everything wrong with the release, and when nothing is, what to report of it. */
export function checkRelease(
  release: { dmg: string; zip: string; team: string },
  run?: Run,
): { problems: string[]; report: Report | null };
