// Types for make-sample.mjs, which tests and electron.vite.config.ts import; keep in step with that file.
export interface SampleCommit {
  /** The folder under scripts/sample/ that holds the files this commit adds or changes. */
  dir: string;
  /** ISO date with offset, used as author and committer date. */
  date: string;
  subject: string;
  body: string;
}
export function commitPlan(): SampleCommit[];
/** The files of the sample after every commit: path (forward slashes) to text. */
export function sampleFiles(): Map<string, string>;
/** Throws when `folder` exists and has anything in it. */
export function checkTarget(folder: string): void;
/** Writes the sample project into `folder` and makes its git history. */
export function makeSample(folder: string): { folder: string; commits: number };
