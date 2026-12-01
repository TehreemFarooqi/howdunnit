// Types for release-notes.mjs, which tests and electron.vite.config.ts import; keep in step with that file.
export interface ChangelogSection {
  /** The text after " · " in the heading, or null when the heading has none. */
  title: string | null;
  /** The section's text without its heading, trimmed. */
  body: string;
}
export function sectionFor(changelog: string, version: string): ChangelogSection | null;
export function releaseTitle(version: string, title: string | null): string;
export function releaseNotes(changelog: string, version: string): { title: string; notes: string };
