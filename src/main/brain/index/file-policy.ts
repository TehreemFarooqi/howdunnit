import { isUtf8 } from 'node:buffer';
import {
  BUILD_OUTPUT_DIRS,
  DEPENDENCY_DIRS,
  GENERATED_HEADERS,
  LOCKFILE_NAMES,
  MINIFIED_AVG_LINE,
  MINIFIED_EXT,
  MINIFIED_NAME,
} from './linguist-patterns';

// What the project index never reads. Path-only rules live here; rules that need the file's bytes come with the reader.
export type PolicySkip =
  | 'documentation'
  | 'dependency'
  | 'vendored'
  | 'generated'
  | 'lockfile'
  | 'build-output'
  | 'minified'
  | 'not-utf8'
  | 'too-large'
  | 'too-many-lines'
  | 'secret-unclosed';

export const WHOLE_READ_MAX = 1024 * 1024;
export const WINDOW_READ_MAX = 8 * 1024 * 1024;
export const MAX_FILE_LINES = 200_000;

const CARGO = ['Cargo.toml'];
const JVM = ['pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts', 'build.sbt'];
const JS = ['package.json', 'tsconfig.json', 'deno.json'];
const PY = ['pyproject.toml', 'setup.py', 'setup.cfg'];
const MAKE = ['Makefile', 'CMakeLists.txt', 'meson.build'];
const DOTNET = ['*.csproj', '*.fsproj', '*.vbproj', '*.sln'];
/**
 * A folder name is build output only when the project builds something there: a manifest of an ecosystem that writes that folder
 * sits beside it (`target` beside Cargo.toml or pom.xml, `dist` beside package.json). The project's own ignore rules are applied by the git
 * listing, not here.
 * By name alone, `target` would drop a Go package of that name and `dist` a source folder of the same name. A name starting with `*`
 * matches a file by its extension.
 */
const OUTPUT_OF: Readonly<Record<string, readonly string[]>> = {
  target: [...CARGO, ...JVM],
  dist: [...JS, ...PY, ...MAKE],
  out: [...JS, ...JVM, ...MAKE],
  build: [...JS, ...JVM, ...PY, ...MAKE],
  release: JS,
  coverage: [...JS, ...PY],
  __generated__: JS,
  bin: DOTNET,
  obj: DOTNET,
};
/** Names only one tool writes: build output wherever they are. */
const TOOL_OUTPUT = new Set(['.next', '.nuxt']);

/** Whether a folder of this name, with these files and folders beside it, is build output by its parent's manifests. */
export function isBuildOutputDir(name: string, siblings: Iterable<string>): boolean {
  if (TOOL_OUTPUT.has(name)) return true;
  if (!Object.hasOwn(OUTPUT_OF, name)) return false;
  const manifests = OUTPUT_OF[name];
  const names = [...siblings];
  return manifests.some((m) => (m.startsWith('*') ? names.some((n) => n.endsWith(m.slice(1))) : names.includes(m)));
}

// Prose drifts from the code it describes, so it is never indexed. Text files that are really
// configuration (requirements.txt, CMakeLists.txt) stay.
const PROSE_EXT = /\.(md|mdx|markdown|rst|adoc)$/i;
const TXT_EXT = /\.txt$/i;
const TXT_CONFIG = /^(requirements|constraints)[\w.-]*\.txt$|^CMakeLists\.txt$/i;

/** The rules that need only the path. Null when the path may be indexed. */
export function pathSkip(rel: string, isOutputDir?: (dirRel: string) => boolean): PolicySkip | null {
  const base = rel.split('/').pop() ?? rel;
  if (PROSE_EXT.test(base)) return 'documentation';
  if (TXT_EXT.test(base) && !TXT_CONFIG.test(base)) return 'documentation';
  const dirs = rel.split('/').slice(0, -1);
  if (dirs.some((d) => DEPENDENCY_DIRS.has(d))) return 'dependency';
  // A folder named like build output is output only when the caller says it is (its manifests, the project's ignore rules); with no caller, by name.
  if (dirs.some((d, i) => BUILD_OUTPUT_DIRS.has(d) && (!isOutputDir || isOutputDir(dirs.slice(0, i + 1).join('/')))))
    return 'build-output';
  if (LOCKFILE_NAMES.has(base)) return 'lockfile';
  if (MINIFIED_NAME.test(base)) return 'minified';
  return null;
}

/** True when a user's `!` pattern names the path or a folder above it. Only policy skips may be re-included, never secrets. */
export function isReincluded(rel: string, reincludes: RegExp[]): boolean {
  if (reincludes.length === 0) return false;
  const parts = rel.split('/');
  return parts.some((_, i) => reincludes.some((re) => re.test(parts.slice(0, i + 1).join('/'))));
}

export const HEAD_BYTES = 64 * 1024;
/** Matches any `.map` name. contentSkip treats such a file as a source map only when its head starts with `{` and contains "mappings". */
const SOURCE_MAP_NAME = /\.map$/i;

/** Drops a multi-byte character cut off at the end of a partial read (at most 3 trailing bytes). */
function withoutCutCharacter(head: Buffer): Buffer {
  for (let back = 1; back <= Math.min(3, head.length); back++) {
    const b = head[head.length - back];
    if ((b & 0xc0) === 0x80) continue; // continuation byte: keep looking for its lead byte
    const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
    return need > back ? head.subarray(0, head.length - back) : head;
  }
  return head;
}

const MARKER_LINES = 30;
const LINE_COMMENT = /^(\/\/|--|;|%|#(?=[\s#!=*-]|$))/;
const DOC_OPEN = /^[rRuUbB]?("""|''')/;
/** The phrases by which a generator says a file is its output; the bare word "generated" is not one, since prose uses it too. */
const SAYS_GENERATED =
  /\b(generated by|auto-?generated|automatically generated|this file is generated|code generated|generated file)\b/i;
const SAYS_DO_NOT_EDIT = /\b(do not|don['’]t)\s+(edit|modify)\b/i;

/**
 * The comment blocks at the top of a file, each as one text: a run of line comments, a star-slash block comment, an HTML comment or a
 * leading docstring. Blank lines may come between blocks, a shebang line may come first, and nothing past the first line of code is read.
 */
function headerBlocks(lines: string[]): string[] {
  const top = lines.slice(0, MARKER_LINES).map((l) => l.replace(/^\uFEFF/, '').trim());
  const blocks: string[] = [];
  let i = top[0]?.startsWith('#!') ? 1 : 0;
  /** The lines from `i` up to and including the first that closes the block (the opening line closes it only past its opener), or the last line read. */
  const until = (close: string, opener: number): string => {
    const from = i;
    while (i < top.length && top[i].indexOf(close, i === from ? opener : 0) < 0) i++;
    return top.slice(from, ++i).join('\n');
  };
  while (i < top.length) {
    const l = top[i];
    const doc = DOC_OPEN.exec(l);
    if (l === '') i++;
    else if (LINE_COMMENT.test(l)) {
      const from = i;
      while (i < top.length && LINE_COMMENT.test(top[i])) i++;
      blocks.push(top.slice(from, i).join('\n'));
    } else if (l.startsWith('/*')) blocks.push(until('*/', 2));
    else if (l.startsWith('<!--')) blocks.push(until('-->', 4));
    else if (doc) blocks.push(until(doc[1], doc[0].length));
    else break;
  }
  return blocks;
}

/** Emphasis marks of the markup a generator may write its notice in; they sit inside the phrases and are not part of the words. */
const EMPHASIS = /[*_`]/g;

/**
 * The general convention of code generators: a comment block at the top of the file says the file is generated and that it must not be
 * edited. One block carries both phrases, or the first block (a licence block that names the generator) carries the generator phrase and
 * the block right after it the do-not-edit phrase. Blocks that only sit together at the top are not joined, and emphasis marks inside
 * the phrases are ignored. Comments further down a file, among the code, never count.
 */
function saysGeneratedDoNotEdit(lines: string[]): boolean {
  const blocks = headerBlocks(lines).map((b) => b.replace(EMPHASIS, ''));
  return blocks.some(
    (b, i) =>
      (SAYS_GENERATED.test(b) && SAYS_DO_NOT_EDIT.test(b)) ||
      (i === 0 && SAYS_GENERATED.test(b) && SAYS_DO_NOT_EDIT.test(blocks[1] ?? '')),
  );
}

/** Checks on the first 64 KiB of a file. Null when the file may be indexed. */
export function contentSkip(rel: string, head: Buffer, wholeFile: boolean): PolicySkip | null {
  if (!isUtf8(wholeFile ? head : withoutCutCharacter(head))) return 'not-utf8';
  const lines = head.toString('utf8').split('\n');
  if (lines.at(-1) === '') lines.pop();
  if (GENERATED_HEADERS.some((h) => lines.slice(0, h.lines).some((l) => h.re.test(l))) || saysGeneratedDoNotEdit(lines))
    return 'generated';
  if (SOURCE_MAP_NAME.test(rel)) {
    const text = head.toString('utf8');
    if (/^\s*\{/.test(text) && text.includes('"mappings"')) return 'minified';
  }
  if (MINIFIED_EXT.test(rel) && lines.length > 0) {
    const chars = lines.reduce((n, l) => n + l.length, 0);
    if (chars / lines.length > MINIFIED_AVG_LINE && chars >= 1000) return 'minified';
  }
  return null;
}
