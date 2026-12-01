// Takes one version's section out of CHANGELOG.md for the release page.
// Usage: node scripts/release-notes.mjs <tag or version> [--changelog <file>] [--out <notes file>]
// Writes the section (without its heading) to the notes file, prints the release title, and exits 1 when the section is missing or empty. No dependency.
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const bare = (version) => String(version).replace(/^v/, '');

/** The section of `version` (heading to the next `## [` heading), or null when it is missing or has no text. */
export function sectionFor(changelog, version) {
  const wanted = bare(version);
  const lines = changelog.replace(/\r\n/g, '\n').split('\n');
  const heading = /^## \[([^\]]+)\](.*)$/;
  const start = lines.findIndex((l) => heading.exec(l)?.[1] === wanted);
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && l.startsWith('## ['));
  if (end < 0) end = lines.length;
  const body = lines
    .slice(start + 1, end)
    .join('\n')
    .trim();
  if (!body) return null;
  const rest = heading.exec(lines[start])[2];
  const title = /·\s*(.+?)\s*$/.exec(rest)?.[1] ?? null;
  return { title, body };
}

/** "howdunnit 0.1.0", then " · " and the heading's title when there is one. */
export function releaseTitle(version, title) {
  return title ? `howdunnit ${bare(version)} · ${title}` : `howdunnit ${bare(version)}`;
}

/** Title and notes for the release page; throws when the changelog has no section for the version. */
export function releaseNotes(changelog, version) {
  const section = sectionFor(changelog, version);
  if (!section) throw new Error(`CHANGELOG.md has no section with text for version ${bare(version)}.`);
  return { title: releaseTitle(version, section.title), notes: `${section.body}\n` };
}

function main() {
  const args = process.argv.slice(2);
  const opt = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
  };
  const version = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
  try {
    if (!version)
      throw new Error('Usage: node scripts/release-notes.mjs <tag or version> [--changelog <file>] [--out <file>]');
    const { title, notes } = releaseNotes(readFileSync(opt('--changelog', 'CHANGELOG.md'), 'utf8'), version);
    writeFileSync(opt('--out', 'release-notes.md'), notes);
    console.log(title);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}

function isMain() {
  if (!process.argv[1] || !existsSync(process.argv[1])) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) main();
