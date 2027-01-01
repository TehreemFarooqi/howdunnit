import { existsSync } from 'node:fs';
import { open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { classifySession, previousLocationCandidates } from './classify';
import { gitCommitFiles, gitCommits, gitWorktrees, runGit, type GitRunner } from './git';
import { encodeProjectPath, isInside, pathKey } from './paths';
import { resolveCalls } from './calls';
import { rebuildGraph } from './graph';
import { isSettingsFile, redactDocs, redactTexts } from './redact';
import { sharedNames } from './scope';
import { chunkLines } from './chunks';
import { langOf, roleOf } from './facts';
import { indexRepoFile, pathTokens } from './repo-index';
import { contentSkip, HEAD_BYTES, WHOLE_READ_MAX, WINDOW_READ_MAX, type PolicySkip } from './file-policy';
import { pathVerdicts } from './path-policy';
import { addSkipExample, CANNOT_OPEN, isBinary, listRepoFiles, userExcluder, type RepoFile } from './repo';
import { readWindows, WindowStop } from './window-reader';
import { ClaudeCodeSource } from './sources/claude-code';
import { parseAhead, type ParseJob, type ParserThreads } from './sources/parse-ahead';
import { CursorSource } from './sources/cursor';
import { PARSER_VERSION } from './sources/constants';
import { capExchange, type Exchange, type ExchangeDrops } from './sources/exchanges';
import type { DiscoverResult, HistorySource, SessionFile } from './sources/types';
import { CURSOR_NOTICE_KEY } from './coverage';
import { MISSING_ON_DISK } from '../../../shared/skip-labels';
import { errorCode } from '../model/errors';
import { lineHasher, REPO_SCHEMA, Store } from './store';
import { memoryNoteText } from './doc-text';
import { chunkText } from './text';
import type { SyncProgress } from '../../../shared/types';
import { isRecord, isSessionInfo, isStringArray, readJson, readJsonOr } from '../model/json';
import type { Coverage, ExcludedSession, ExclusionReason, NewDoc } from '../types';

export interface SyncOptions {
  projectDir: string;
  dbPath: string;
  /** Claude Code's config folder; defaults to CLAUDE_CONFIG_DIR or ~/.claude. */
  claudeDir?: string;
  /** Cursor user folder. Tests set it; the app leaves it unset and reads the real folder. */
  cursorDir?: string;
  /** The coding agents whose history is read; Claude Code and Cursor when absent. */
  sources?: readonly HistorySource[];
  /** Folders the user confirmed this project used to live in. */
  previousLocations?: string[];
  excludeGlobs?: string[];
  excludeSessions?: string[];
  /** Keep snippets from sessions Claude Code has deleted (default true). */
  keepDeletedHistory?: boolean;
  /** Called as the sync moves through its phases, and per file while reading code. */
  progress?: (p: SyncProgress) => void;
  /** Runs after history and memory are read and before coverage is written. The index layer does not know what it does. */
  afterHistory?: (store: Store, o: { prune: boolean }) => Promise<void>;
  /** Whether the code that was read gives nothing to work from. Asked of the index layer's caller, which knows what is made of it. */
  holdsNothing?: (store: Store) => Promise<boolean>;
  /** How every git call of the sync is made; starts the real git when absent. A test that is not about git gives one that answers itself. */
  git?: GitRunner;
  /** The threads Claude Code session files are parsed on; without it the sync parses them itself. */
  parser?: ParserThreads;
}

interface SessionInfo {
  /** History source id that indexed this session (`claude-code`, `cursor`, ...). */
  source?: string;
  sessionId: string;
  subagentOf?: string;
  inProjectDir: boolean;
  /** The history folder the file sits in. */
  folderName?: string;
  included: boolean;
  reason?: ExclusionReason;
  outsidePaths: string[];
  cwds: string[];
  firstTs?: number;
  lastTs?: number;
  unknownTypes: Record<string, number>;
  malformedLines: number;
  /** Records and exchanges left out of this session's exchanges, by rule; present only when something was left out. */
  dropped?: ExchangeDrops;
}

/** The roots a history folder is named after: sessions in it may record the same path under another profile name. */
const ownRoots = (folderName: string | undefined, roots: string[]): string[] =>
  folderName === undefined ? [] : roots.filter((r) => encodeProjectPath(r).toLowerCase() === folderName.toLowerCase());

/**
 * Who owns a history folder: the root whose encoded name is the longest prefix of the folder's name (the name itself, or the
 * name followed by `-`), among live and retired roots together. A tie between a live and a retired root (the same encoding,
 * as `my-app` and `my\app` have) goes to the retired one: when it is unclear whose folder it is, it is not read again.
 */
function folderOwner(
  folderName: string | undefined,
  scope: { live: string[]; retired: string[] },
): 'live' | 'retired' | undefined {
  if (folderName === undefined) return undefined;
  const name = folderName.toLowerCase();
  const longest = (roots: string[]): number => {
    let best = -1;
    for (const r of roots) {
      const enc = encodeProjectPath(r).toLowerCase();
      if (name === enc || name.startsWith(`${enc}-`)) best = Math.max(best, enc.length);
    }
    return best;
  };
  const live = longest(scope.live);
  const retired = longest(scope.retired);
  if (live < 0 && retired < 0) return undefined;
  return retired >= live ? 'retired' : 'live';
}

/** A folder with its own .git (a repository or a worktree's link file). */
const isRepo = (dir: string): boolean => existsSync(join(dir, '.git'));

const unchanged = (row: { size: number; mtimeMs: number } | undefined, size: number, mtimeMs: number): boolean =>
  !!row && row.size === size && row.mtimeMs === Math.trunc(mtimeMs);

/** Bring one project's index up to date and report its coverage. Reads the project and ~/.claude; writes only the index file. */
export async function syncIndex(o: SyncOptions): Promise<Coverage> {
  const started = Date.now();
  const projectDir = resolve(o.projectDir);
  // With the default cache a large index is written through 2 MB, and the time of a first read swings widely.
  const store = new Store(o.dbPath, { cacheMb: 64 });
  const git = o.git ?? runGit;
  try {
    // An index synced before this run (by any version) may hold an agreement given before Cursor chats were read.
    const indexedBefore = store.meta.get('coverage') !== undefined;
    // Worktrees git has ever reported are remembered: removing one must not drop its sessions (keep-history).
    // They are only remembered so that what was indexed from them stays: sessions and notes are found under the worktrees git lists now.
    const known = readJson(store.meta.get('worktrees') ?? '[]', isStringArray, 'meta.worktrees');
    const listedNow = await spellings(await gitWorktrees(projectDir, git));
    // A remembered one stays as it was written: a link that has since taken its place names another folder.
    const worktrees = [...new Map([...known, ...listedNow].map((w) => [pathKey(w), w])).values()];
    store.meta.set('worktrees', JSON.stringify(worktrees));
    // Never an ancestor of the project: it would take in every sibling folder's history.
    const notAncestor = (r: string): boolean => !(isInside(projectDir, r) && pathKey(r) !== pathKey(projectDir));
    const named = await spellings([projectDir, ...(o.previousLocations ?? [])]);
    const roots = [...new Map([...named, ...worktrees].map((r) => [pathKey(r), r])).values()].filter(notAncestor);
    const liveKeys = new Set(
      (await spellings([projectDir, ...listedNow, ...(o.previousLocations ?? [])])).filter(notAncestor).map(pathKey),
    );
    // A folder git no longer lists may be another repository's now: nothing new is taken from it.
    const retired = roots.filter((r) => !liveKeys.has(pathKey(r)));
    const live = roots.filter((r) => liveKeys.has(pathKey(r)));
    // A new parser version also re-parses every session, so every session is read under the current rules.
    // Folder names Claude Code would give another existing folder too: other sessions' temp files there are uncertain.
    const sharedTemp = await sharedNames(roots);
    const signature = JSON.stringify([
      PARSER_VERSION,
      roots.map(pathKey).sort(),
      [...(o.excludeSessions ?? [])].sort(),
      sharedTemp,
    ]);

    // A changed parser version re-reads every file once (new redaction, new parsing), and so does a stored layout stamp that
    // is not the current one: a local re-read, nothing leaves the machine.
    const rebuild =
      store.meta.get('index-version') !== String(PARSER_VERSION) || !store.fileTable.hasCurrentFileIndex();
    // While a full re-read runs the file table is half old and half new: the marker comes off and goes back on after the pass.
    const marker = store.meta.get('repo-schema');
    if (rebuild && marker !== undefined) store.meta.set('repo-schema', '0');
    let repo = await syncRepo(store, projectDir, o.excludeGlobs ?? [], rebuild, git, o.progress);
    if (repo.problem) {
      // Nothing was read: what an earlier read left stays as it was, and so do the numbers about it.
      if (marker !== undefined) store.meta.set('repo-schema', marker);
      const before = readJsonOr<Record<string, unknown> | null>(store.meta.get('coverage'), isRecord, null)?.repo as
        Coverage['repo'] | undefined;
      if (before) {
        const { files, skipped, skippedExamples, tooLarge } = before;
        repo = { ...repo, files, skipped, skippedExamples, tooLarge };
      }
    } else if (await o.holdsNothing?.(store)) repo.problemReason = 'nothing-read';
    o.progress?.({ phase: 'git' });
    // When git can't read the repo, what earlier runs indexed is kept rather than wiped.
    let commits = repo.problem ? undefined : await gitCommits(projectDir, undefined, git);
    // gitCommits answers with an empty list when git fails. An empty answer for a folder whose index already holds commits
    // is treated as a failed read, so nothing stored about commits is replaced with nothing.
    if (commits && !commits.length && store.docs.distinctLocators('commit') > 0) {
      console.warn('git returned no commits for a project whose index has some; keeping the earlier commit data');
      commits = undefined;
    }
    if (commits) {
      const files = await gitCommitFiles(projectDir, undefined, git);
      // Commits but no file lists means git failed on the second call: keep the earlier lists rather than empty them.
      if (commits.length && !files.length)
        console.warn('commit file lists could not be read; keeping the earlier ones');
      // A path is stored and (in commit summaries) sent: it passes the same rule as the working tree.
      const touched = [...new Set(files.flatMap((c) => c.paths))];
      const verdicts = await pathVerdicts(touched, userExcluder(o.excludeGlobs ?? []));
      const kept = new Set(touched.filter((_, i) => verdicts[i] === 'ok'));
      store.docs.replaceSource(
        'git',
        await redactDocs(commits),
        commits.length && !files.length
          ? undefined
          : files.flatMap((c) => c.paths.filter((p) => kept.has(p)).map((path) => ({ sha: c.sha, path }))),
      );
    }

    // An unreadable history folder leaves that source's history as it was, instead of reading as "all deleted".
    o.progress?.({ phase: 'history' });
    const sources = o.sources ?? [new ClaudeCodeSource(o.claudeDir), new CursorSource(o.cursorDir)];
    const pendingKey = 'history-incomplete';
    const pendingFilesKey = 'history-retry-files';
    const {
      reads,
      readable,
      historyProblem,
      historyProblemSource,
      unreadable,
      unfinished,
      unfinishedFiles,
      unreadableChats,
    } = await withSyncSources(sources, async () => {
      const reads = await Promise.all(sources.map(async (source) => ({ source, problem: await source.readProblem() })));
      const failedRead = reads.find((r) => r.problem);
      const historyProblem = failedRead?.problem;
      const historyProblemSource = failedRead?.source.id;
      const readable = reads.filter((r) => !r.problem).map((r) => r.source);
      // A source or chat that could not be read last time is parsed again even when the shared stamp matches, so a
      // Cursor problem does not make the next good read skip it, and one failing chat only retries itself.
      const pendingSources = new Set(readJsonOr(store.meta.get(pendingKey), isStringArray, []));
      const pendingFiles = new Set(readJsonOr(store.meta.get(pendingFilesKey), isStringArray, []));
      const reclassifyFor = (source: HistorySource, path?: string): boolean =>
        store.meta.get('classification') !== signature ||
        pendingSources.has(source.id) ||
        (path !== undefined && pendingFiles.has(path));
      // Stored sessions of a source or folder that could not be read are held as they are, but still obey the user's exclusions and today's rules.
      const synced = await syncSessions(
        store,
        readable,
        sources,
        { all: roots, live, retired },
        o,
        reclassifyFor,
        sharedTemp,
      );
      for (const read of reads) if (read.problem) synced.unfinished.add(read.source.id);
      return { reads, readable, historyProblem, historyProblemSource, ...synced };
    });
    // Held sessions are not yet under today's rules or parser. A source that finished still gets the stamp, so one
    // broken source does not make every other source re-parse. When every source is held, the stamp stays as it was.
    if (unfinished.size === 0) {
      store.meta.set('classification', signature);
      store.meta.set(pendingKey, '[]');
    } else if (sources.some((source) => !unfinished.has(source.id))) {
      store.meta.set('classification', signature);
      store.meta.set(pendingKey, JSON.stringify([...unfinished]));
    }
    store.meta.set(pendingFilesKey, JSON.stringify([...unfinishedFiles]));
    o.progress?.({ phase: 'memory' });
    const shared = sharedHistoryFolders(store, roots);
    // Memory notes are pruned to the folders read: an unreadable source leaves them all as they were, and an unreadable
    // folder leaves the notes inside it (a project's history folder holds its memory folder).
    const heldSources = sources.filter((source) => !readable.includes(source));
    // Every readable source still contributes its memory folders. An unreadable subfolder is already in
    // `unreadable`, which keeps the notes inside it; skipping the whole source would delete the rest.
    const memoryFiles = await syncMemory(
      store,
      (await Promise.all(readable.map((x) => x.memoryDirs(live))))
        .flat()
        .filter((d) => !shared.dirs.has(pathKey(dirname(d)))),
      // A retired worktree's notes already indexed stay and follow their file; a new note there is not taken.
      (await Promise.all(readable.map((x) => x.memoryDirs(retired))))
        .flat()
        .filter((d) => !shared.dirs.has(pathKey(dirname(d)))),
      rebuild,
      unreadable,
      heldSources,
    );

    // Whatever follows the history gets the same prune rule: only when git and a non-Cursor source folder were both read
    // this time may a record lose its place, so an unreadable source never reads as "all deleted". A Cursor problem keeps
    // its stored chats held (so decision evidence stays in the index), and an unreadable subfolder or single held/failing
    // file likewise leaves stored documents intact.
    const blocksPrune = reads.some((r) => r.problem && r.source.id !== 'cursor');
    if (o.afterHistory) await o.afterHistory(store, { prune: !!commits && !blocksPrune });

    const cursorNotice = cursorFirstSeen(store, sources, indexedBefore);
    const coverage = {
      ...buildCoverage(store, projectDir, roots, repo, commits, memoryFiles, Date.now() - started),
      historyProblem,
      historyProblemSource,
      unreadableChats,
      ...(cursorNotice ? { cursorNotice } : {}),
      sharedHistoryWith: shared.paths,
    };
    store.meta.set('coverage', JSON.stringify(coverage));
    if (!repo.problem && unfinished.size === 0) store.meta.set('index-version', String(PARSER_VERSION));
    return coverage;
  } finally {
    store.close();
  }
}

/**
 * History folders another path also writes to: a session there started outside the project, in a folder whose name
 * encodes to the same folder name (example_app and example-app). Their memory notes can't be told apart, so they are left out.
 */
function sharedHistoryFolders(store: Store, roots: string[]): { dirs: Set<string>; paths: string[] } {
  const dirs = new Set<string>();
  const paths = new Map<string, string>();
  for (const row of store.files.all('session')) {
    const info = readJson(row.info, isSessionInfo, 'files.info') as SessionInfo;
    const first = info.cwds[0];
    if (info.subagentOf || !info.inProjectDir || !first || roots.some((r) => isInside(first, r))) continue;
    const dir = dirname(row.path);
    if (encodeProjectPath(first).toLowerCase() !== basename(dir).toLowerCase()) continue;
    dirs.add(pathKey(dir));
    paths.set(pathKey(first), first);
  }
  return { dirs, paths: [...paths.values()] };
}

/** Each folder as given and, when it exists, its real path: a junction or an 8.3 short name spells the same folder differently, and sessions record whichever was used. */
async function spellings(paths: string[]): Promise<string[]> {
  const out = new Map<string, string>();
  for (const p of paths) {
    for (const s of [resolve(p), await realpath(p).catch(() => undefined)]) if (s) out.set(pathKey(s), s);
  }
  return [...out.values()];
}

const CONTENT_SKIPS: PolicySkip[] = ['generated', 'minified', 'not-utf8', 'too-many-lines', 'secret-unclosed'];
const contentReason = (info: string | undefined): PolicySkip | undefined =>
  CONTENT_SKIPS.find((r) => info?.includes(`"${r}"`));

/** Reads a listed file and writes it to the index, or records it as binary or blank. The `files` row is written in every case so the file is not re-read until it changes. */
export async function storeRepoFile(
  store: Store,
  f: RepoFile,
): Promise<'text' | 'binary' | 'blank' | 'too-large' | PolicySkip> {
  // The hash is null for a file that is not indexed: the change log then reads it as gone.
  const put = (info: string, hash: string | null = null): void =>
    store.files.putRepoFile(
      { path: f.abs, kind: 'repo', size: f.size, mtimeMs: f.mtimeMs, present: true, info },
      f.rel,
      hash,
    );
  const skip = <T extends 'binary' | 'too-large' | PolicySkip>(why: T): T => {
    store.docs.deleteSource(f.abs);
    store.fileTable.deleteFileIndex(f.abs);
    put(JSON.stringify({ skipped: why }));
    return why;
  };
  // The size on disk now, not the listing's: a file can grow between the listing and this read.
  const fh = await open(f.abs, 'r');
  let buf: Buffer;
  let windowed = false;
  try {
    const { size } = await fh.stat();
    if (size > WINDOW_READ_MAX) return skip('too-large');
    if (size <= WHOLE_READ_MAX) {
      buf = await fh.readFile();
      if (buf.length > WHOLE_READ_MAX) return skip('too-large'); // grew while it was read
    } else {
      // Between 1 and 8 MiB: only code and config are read, and only through the head here; the rest is streamed in windows.
      const role = roleOf(f.rel);
      if (role !== 'code' && role !== 'config') return skip('too-large');
      buf = Buffer.alloc(HEAD_BYTES);
      const { bytesRead } = await fh.read(buf, 0, HEAD_BYTES, 0);
      buf = buf.subarray(0, bytesRead);
      windowed = true;
    }
  } finally {
    await fh.close();
  }
  if (isBinary(buf)) return skip('binary');
  const head = buf.subarray(0, HEAD_BYTES);
  let content = contentSkip(f.rel, head, !windowed && buf.length <= HEAD_BYTES);
  // A re-included path may be generated or minified; it still has to be text.
  if (f.reincluded && (content === 'generated' || content === 'minified')) content = null;
  if (content) return skip(content);
  if (windowed) return storeWindowed(store, f, skip, put);
  const text = buf.toString('utf8');
  const hash = await indexRepoFile(store, f, text);
  if (hash === null) {
    put('{"skipped":"blank"}');
    return 'blank';
  }
  put(JSON.stringify({ chars: text.length }), hash);
  return 'text';
}

/** A 1 to 8 MiB code or config file: read, redacted and chunked window by window, with no symbols or imports. Nothing is stored unless the whole file passes. */
async function storeWindowed(
  store: Store,
  f: RepoFile,
  skip: <T extends 'binary' | PolicySkip>(why: T) => T,
  put: (info: string, hash?: string | null) => void,
): Promise<'text' | 'blank' | 'binary' | PolicySkip> {
  const chunks: NewDoc[] = [];
  let lines = 0;
  let chars = 0;
  const hasher = lineHasher();
  try {
    for await (const w of readWindows(f.abs, {
      redact: async (t) => (await redactTexts([t], isSettingsFile(f.rel)))[0],
    })) {
      // The binary check saw only the first 64 KiB; a NUL further in means the file is not text.
      if (w.lines.some((l) => l.includes('\0'))) return skip('binary');
      chunks.push(...chunkLines(f.rel, w.lines, w.firstLine, f.abs, f.mtimeMs));
      hasher.add(w.lines);
      for (const line of w.lines) chars += line.length + 1;
      lines = w.firstLine + w.lines.length - 1;
    }
  } catch (e) {
    if (e instanceof WindowStop) return skip(e.reason);
    throw e;
  }
  if (chunks.length === 0) {
    store.docs.deleteSource(f.abs);
    store.fileTable.deleteFileIndex(f.abs);
    put('{"skipped":"blank"}');
    return 'blank';
  }
  // Defence in depth: the same last pass over the chunk texts that a whole read gets (repo-index.ts).
  store.docs.replaceSource(f.abs, await redactDocs(chunks));
  store.fileTable.replaceFileIndex({
    path: f.abs,
    rel: f.rel,
    lang: langOf(f.rel),
    role: roleOf(f.rel),
    method: 'none',
    lines,
    pathTokens: pathTokens(f.rel),
    symbolTokens: '',
    symbols: [],
    imports: [],
  });
  put(JSON.stringify({ chars }), hasher.digest());
  return 'text';
}

async function syncRepo(
  store: Store,
  root: string,
  excludeGlobs: string[],
  rebuild: boolean,
  git: GitRunner,
  progress?: (p: SyncProgress) => void,
): Promise<Coverage['repo']> {
  const listing = await listRepoFiles(root, excludeGlobs, git);
  const { files, skipped, skippedExamples, tooLarge, policy, problem, problemReason } = listing;
  if (problem) return { files: 0, skipped, problem, problemReason };
  // A folder that went while it was listed would look like a project with every file deleted.
  await stat(root);
  // A changed exclude list or .gitattributes can re-include a cached skip or drop a re-include: look at every file again
  // (history and notes are not touched).
  if (store.meta.get('policy') !== policy) rebuild = true;
  // The first pass over a project logs every file as added; this marks that batch so a reader can tell it from real edits.
  if (store.meta.get('repo-schema') === undefined && store.meta.get('changes-baseline') === undefined)
    store.meta.set('changes-baseline', 'initial');
  const count = (why: string, rel: string): void => {
    skipped[why] = (skipped[why] ?? 0) + 1;
    addSkipExample(skippedExamples, why, rel);
  };
  const seen = new Set<string>();
  // A full re-read that cannot open a file leaves its old reading in place. No size matches -1, so the next reading takes it.
  const readAgainLater = (row: ReturnType<Store['files']['get']>): void => {
    if (rebuild && row) store.files.putFile({ ...row, size: -1 });
  };
  const total = files.length;
  let indexed = 0;
  let changed = false; // a file was read again or removed: the call edges are resolved again
  for (const [i, f] of files.entries()) {
    progress?.({ phase: 'code', done: i, total });
    seen.add(f.abs);
    const row = store.files.get(f.abs);
    if (!rebuild && unchanged(row, f.size, f.mtimeMs)) {
      const why =
        ['binary', 'blank', 'too-large'].find((r) => row?.info.includes(`"${r}"`)) ?? contentReason(row?.info);
      if (why) {
        count(why, f.rel);
        if (why === 'too-large') tooLarge.push(f.rel);
      } else indexed++;
      continue;
    }
    let kind: Awaited<ReturnType<typeof storeRepoFile>>;
    try {
      kind = await storeRepoFile(store, f);
    } catch (err) {
      const code = errorCode(err) ?? '';
      if (!CANNOT_OPEN.has(code)) throw err;
      const gone = code === 'ENOENT';
      if (gone) {
        await stat(root);
        seen.delete(f.abs);
      } else readAgainLater(row);
      count(gone && listing.fromGit ? MISSING_ON_DISK : 'unreadable', f.rel);
      continue;
    }
    changed = true;
    if (kind === 'text') indexed++;
    else {
      count(kind, f.rel);
      if (kind === 'too-large') tooLarge.push(f.rel);
    }
  }
  progress?.({ phase: 'code', done: total, total });
  // What is there and could not be opened keeps what was read of it.
  const unread = listing.unread.map((rel) => join(root, rel));
  const kept = (path: string): boolean => unread.some((u) => (u.endsWith(sep) ? path.startsWith(u) : path === u));
  for (const row of store.files.all('repo')) {
    if (seen.has(row.path)) continue;
    if (kept(row.path)) {
      readAgainLater(row);
      continue;
    }
    changed = true;
    store.docs.deleteSource(row.path);
    store.files.removeRepoFile(row.path);
  }
  // Only a finished pass marks the file table current; a failed listing returned above and never gets here.
  rebuildGraph(store);
  // Every call edge names symbol ids and what other files define, so one changed file can change any file's edges: all are resolved again.
  if (changed || store.meta.get('call-edges') !== String(PARSER_VERSION)) {
    resolveCalls(store);
    store.meta.set('call-edges', String(PARSER_VERSION));
  }
  store.meta.set('repo-schema', String(REPO_SCHEMA));
  store.meta.set('policy', policy);
  return { files: indexed, skipped, skippedExamples, tooLarge };
}

/**
 * Returns the history folders that could not be listed. `readable` are the sources that can be read now; `sources` is every
 * source. A stored session of a source that cannot be read, or inside a folder that could not be listed, is held: it is not
 * taken for deleted, but the user's exclusions, the scope rule and today's redaction still apply to it.
 */
async function syncSessions(
  store: Store,
  readable: readonly HistorySource[],
  sources: readonly HistorySource[],
  /** `all` is what a session is judged against; sessions are discovered under `live` (the project and the worktrees git lists), and under `retired` (worktrees git no longer lists) only when already indexed. */
  scope: { all: string[]; live: string[]; retired: string[] },
  o: SyncOptions,
  reclassifyFor: (source: HistorySource, path?: string) => boolean,
  shared: string[],
): Promise<{ unreadable: string[]; unfinished: Set<string>; unfinishedFiles: Set<string>; unreadableChats: number }> {
  const found: Array<{ source: HistorySource; f: SessionFile }> = [];
  /** Session files whose history folder only retired worktrees own and whose row was included: kept as stored, never read again. */
  const frozen = new Set<string>();
  /** Files left exactly as stored and not read: retired-owned or unowned files under a retired root whose row was not included, or no row. */
  const left = new Set<string>();
  const unreadable: string[] = [];
  const unfinished = new Set<string>();
  const unfinishedFiles = new Set<string>();
  // A history folder belongs to the root whose name is the longest prefix of the folder's name (`folderOwner`), so a session
  // started in a subfolder belongs to the root above it, and a sibling such as `app-feature` belongs to the retired worktree
  // of that name, not to `app`. What a retired root owns may belong to another repository now: it is frozen, or not taken in.
  const keepStored = (f: SessionFile): void =>
    void (storedAsIncluded(store.files.get(f.path)) ? frozen.add(f.path) : left.add(f.path));
  const recordUnreadable = (res: DiscoverResult, sourceId: string): void => {
    const singleFiles = new Set(res.unreadableFiles ?? []);
    unreadable.push(...res.unreadable);
    for (const p of singleFiles) unfinishedFiles.add(p);
    if (res.unreadable.some((p) => !singleFiles.has(p))) unfinished.add(sourceId);
  };
  for (const source of readable) {
    const d = await source.discover(scope.live);
    const seen = new Set(d.files.map((f) => f.path));
    for (const f of d.files) {
      if (folderOwner(f.folderName, scope) === 'retired') keepStored(f);
      else found.push({ source, f });
    }
    recordUnreadable(d, source.id);
    if (!scope.retired.length) continue;
    const old = await source.discover(scope.retired);
    for (const f of old.files) {
      if (!seen.has(f.path)) keepStored(f);
    }
    recordUnreadable(old, source.id);
  }
  const onDisk = new Set([...found.map((x) => x.f.path), ...left]);
  for (const path of frozen) {
    const row = store.files.get(path);
    // On disk again after being marked deleted: present again, but the stored content stays.
    if (row && !row.present) store.files.putFile({ ...row, present: true });
  }
  const excludedIds = new Set(o.excludeSessions ?? []);
  let unreadableChats = 0;
  const excluded = (f: SessionFile): boolean => excludedIds.has(f.subagentOf ?? f.sessionId);
  /** The stored row of a session, or 'current' when the file needs no reading. */
  const stored = (source: HistorySource, f: SessionFile) => {
    const row = store.files.get(f.path);
    const current = row?.present && !reclassifyFor(source, f.path) && unchanged(row, f.size, f.mtimeMs);
    return current ? 'current' : row;
  };
  // A session of a live root's folder (or a subfolder of it) that was included before is judged against every root: it may
  // have gone into a worktree that is retired now. Any other file (first seen now, or left out before) is judged against the
  // live roots only: a retired root's path may belong to another project now.
  const rootsFor = (row: Parameters<typeof storedAsIncluded>[0]): string[] =>
    row && storedAsIncluded(row) ? scope.all : scope.live;
  // What the loop below will parse, in its order, for the threads to work ahead on.
  const jobs = o.parser
    ? found.flatMap(({ source, f }): ParseJob[] => {
        if (!(source instanceof ClaudeCodeSource) || excluded(f)) return [];
        const row = stored(source, f);
        return row === 'current' ? [] : [{ file: f, roots: rootsFor(row), sharedNames: shared }];
      })
    : [];
  const ahead = o.parser ? parseAhead(jobs, o.parser) : null;
  try {
    for (const { source, f } of found) {
      const row = stored(source, f);
      if (row === 'current') continue;
      // Exclusion is applied before the file is parsed. A parse that throws must not leave an excluded chat in the index.
      if (excluded(f)) {
        store.docs.deleteSource(f.path);
        store.files.putFile({
          path: f.path,
          kind: 'session',
          size: f.size,
          mtimeMs: f.mtimeMs,
          present: true,
          info: JSON.stringify(excludedByUser(f)),
        });
        continue;
      }
      const roots = rootsFor(row);
      let parsed;
      try {
        parsed = (await ahead?.take(f.path)) ?? (await source.parse(f, roots, { sharedNames: shared }));
      } catch (err) {
        // One chat that cannot be read must not abort the sync. Its stored documents stay as they are.
        // Only that file stays on the retry list, so other chats of the same source do not re-parse every sync.
        console.warn(historyReadWarning(err));
        unfinishedFiles.add(f.path);
        unreadableChats += 1;
        continue;
      }
      const cls = classifySession(parsed.cwds, roots, isRepo, f.inProjectDir ? ownRoots(f.folderName, roots) : []);
      const info: SessionInfo = {
        source: source.id,
        sessionId: parsed.sessionId,
        subagentOf: f.subagentOf,
        inProjectDir: f.inProjectDir,
        folderName: f.folderName,
        included: cls.included,
        reason: cls.reason,
        outsidePaths: cls.outsidePaths,
        cwds: parsed.cwds,
        firstTs: parsed.firstTs,
        lastTs: parsed.lastTs,
        unknownTypes: parsed.unknownTypes,
        malformedLines: parsed.malformedLines,
        dropped:
          parsed.exchangeDrops && Object.values(parsed.exchangeDrops).some((n) => n > 0)
            ? parsed.exchangeDrops
            : undefined,
      };
      if (cls.included) {
        const docs = await redactDocs(parsed.docs);
        store.docs.replaceSource(f.path, docs);
        store.history.replaceExchanges(f.path, parsed.sessionId, await redactExchanges(parsed.exchanges));
      } else store.docs.deleteSource(f.path);
      store.files.putFile({
        path: f.path,
        kind: 'session',
        size: f.size,
        mtimeMs: f.mtimeMs,
        present: true,
        info: JSON.stringify(info),
      });
    }
  } finally {
    await ahead?.close();
  }

  // Sessions Claude Code has deleted: keep their snippets (default) if they still belong to the project.
  const roots = scope.all;
  for (const row of store.files.all('session')) {
    if (onDisk.has(row.path)) continue;
    const isFrozen = frozen.has(row.path);
    // A row nobody owns (an earlier Claude folder) is handled as the first source would.
    const src = sources.find((x) => x.owns(row.path)) ?? sources[0];
    if (!src) continue;
    const info = readJson(row.info, isSessionInfo, 'files.info') as SessionInfo;
    const stillOurs =
      info.included &&
      classifySession(info.cwds, roots, isRepo, info.inProjectDir ? ownRoots(info.folderName, roots) : []).included &&
      !excludedIds.has(info.subagentOf ?? info.sessionId);
    // Unreadable says nothing about whether a session was deleted: it is neither marked absent nor dropped for
    // keepDeletedHistory, but exclusions, scope and redaction still apply to what is stored.
    const held = !readable.includes(src) || unreadable.some((dir) => isInside(row.path, dir));
    if (stillOurs && (held || isFrozen || o.keepDeletedHistory !== false)) {
      if (row.present && !held && !isFrozen) store.files.putFile({ ...row, present: false });
      // It can't be parsed again, so when the rules change they are applied to what was stored.
      if (reclassifyFor(src, row.path)) {
        const kept = store.docs
          .docsOf(row.path)
          .flatMap((d) => src.restrictStored(d, info.cwds[0] ?? roots[0], roots, { sharedNames: shared }) ?? []);
        store.docs.replaceSource(row.path, await redactDocs(kept));
        // Its stored exchanges too: they are redacted again as the documents are.
        const exchanges = store.history.exchangesOfSource(row.path);
        if (exchanges.length)
          store.history.replaceExchanges(row.path, info.sessionId, await redactExchanges(exchanges));
      }
    } else {
      store.docs.deleteSource(row.path);
      store.files.deleteFile(row.path);
    }
  }

  // A subagent run belongs to the project only if its parent session does.
  const rows = store.files
    .all('session')
    .map((row) => ({ row, info: readJson(row.info, isSessionInfo, 'files.info') as SessionInfo }));
  const parents = new Set(rows.filter((x) => !x.info.subagentOf && x.info.included).map((x) => x.info.sessionId));
  for (const x of rows) {
    if (!x.info.subagentOf || !x.info.included || parents.has(x.info.subagentOf)) continue;
    store.docs.deleteSource(x.row.path);
    store.files.putFile({ ...x.row, info: JSON.stringify({ ...x.info, included: false, reason: 'outside-folder' }) });
  }
  return { unreadable, unfinished, unfinishedFiles, unreadableChats };
}

function withSyncSources<T>(sources: readonly HistorySource[], fn: () => Promise<T>): Promise<T> {
  const run = sources.reduceRight<() => Promise<T>>(
    (next, source) => (source.withinSync ? () => source.withinSync!(next) : next),
    fn,
  );
  return run();
}

/**
 * The number of Cursor chats to name in a one-time notice, or 0. The notice is for an index that was synced before
 * Cursor chats were read, the first time one of its Cursor chats is included: an agreement given then named only
 * Claude Code. It is not asked for again (the agreement covers the project's history); it stays in stored coverage
 * until a later sync after delivery so background refreshes never hide an unseen notice. A new index never shows it:
 * its prepare sheet already names Cursor.
 */
function cursorFirstSeen(store: Store, sources: readonly HistorySource[], indexedBefore: boolean): number {
  const state = store.meta.get(CURSOR_NOTICE_KEY);
  if (state === 'not-needed' || state === 'shown') return 0;
  if (state === 'delivered') {
    store.meta.set(CURSOR_NOTICE_KEY, 'shown');
    return 0;
  }
  if (!indexedBefore) {
    store.meta.set(CURSOR_NOTICE_KEY, 'not-needed');
    return 0;
  }
  const cursor = sources.find((source) => source.id === 'cursor');
  if (!cursor) return 0;
  const chats = store.files
    .all('session')
    .filter((row) => row.present && cursor.owns(row.path) && storedAsIncluded(row)).length;
  if (chats > 0) {
    store.meta.set(CURSOR_NOTICE_KEY, 'pending');
    return chats;
  }
  if (state === 'pending') {
    const prev = readJsonOr<Record<string, unknown> | null>(store.meta.get('coverage'), isRecord, null);
    return typeof prev?.cursorNotice === 'number' && prev.cursorNotice > 0 ? prev.cursorNotice : 0;
  }
  return 0;
}

/** The row written when the user has excluded the chat. Nothing from the file is read. */
function excludedByUser(f: SessionFile): SessionInfo {
  return {
    sessionId: f.sessionId,
    subagentOf: f.subagentOf,
    inProjectDir: f.inProjectDir,
    folderName: f.folderName,
    included: false,
    reason: 'excluded-by-user',
    outsidePaths: [],
    cwds: [],
    unknownTypes: {},
    malformedLines: 0,
  };
}

/**
 * A warning a log may keep. The error text and every path are dropped: a message can name a database file, and a user
 * folder on Windows contains the account name. Only a short error code is kept, and only when it is not itself a path.
 */
function historyReadWarning(err: unknown): string {
  const code = (err as { code?: unknown }).code;
  const detail = typeof code === 'string' && /^[A-Za-z0-9_]+$/.test(code) ? code : 'unreadable';
  return `could not read history (${detail})`;
}

/** Whether a stored session row says the session was included: an excluded row grants nothing. */
function storedAsIncluded(row: { info: string } | undefined | null): boolean {
  return !!row && (readJson(row.info, isSessionInfo, 'files.info') as SessionInfo).included;
}

/** Full redaction first, then the caps: a cut must not split a key from its markers. */
async function redactExchanges(rows: Exchange[]): Promise<Exchange[]> {
  const clean = await redactTexts(rows.flatMap((e) => [e.userText, e.replyText, e.progressText]));
  return rows.map((e, i) =>
    capExchange({ ...e, userText: clean[3 * i], replyText: clean[3 * i + 1], progressText: clean[3 * i + 2] }),
  );
}

/** `unreadable`: history folders that could not be listed; a stored note inside one is kept, since it may only be hidden. */
async function syncMemory(
  store: Store,
  dirs: string[],
  retiredDirs: string[],
  rebuild: boolean,
  unreadable: string[],
  /** Sources that could not be read. Their notes stay; they are not taken for deleted. */
  heldSources: readonly HistorySource[] = [],
): Promise<number> {
  const seen = new Set<string>();
  const live = new Set(dirs.map(pathKey));
  for (const dir of [...dirs, ...retiredDirs.filter((d) => !live.has(pathKey(d)))]) {
    const retired = !live.has(pathKey(dir));
    for (const name of (await readdir(dir)).filter((n) => n.toLowerCase().endsWith('.md'))) {
      const path = join(dir, name);
      // A note in a folder git no longer lists is taken only if it was indexed before.
      // History there is frozen as it was when the worktree retired: a note indexed before is kept as stored and never read
      // again (the folder may belong to another repository now). A full re-read still applies today's redaction to the stored text.
      if (retired) {
        if (!store.files.get(path)) continue;
        seen.add(path);
        if (rebuild) store.docs.replaceSource(path, await redactDocs(store.docs.docsOf(path)));
        continue;
      }
      const s = await stat(path);
      seen.add(path);
      if (!rebuild && unchanged(store.files.get(path), s.size, s.mtimeMs)) continue;
      const text = await readFile(path, 'utf8');
      const docs = chunkText(text).map((c) => ({
        kind: 'memory' as const,
        source: path,
        locator: name,
        ts: s.mtimeMs,
        text: memoryNoteText(name, c),
      }));
      store.docs.replaceSource(path, await redactDocs(docs));
      store.files.putFile({ path, kind: 'memory', size: s.size, mtimeMs: s.mtimeMs, present: true, info: '{}' });
    }
  }
  let held = 0;
  for (const row of store.files.all('memory')) {
    if (seen.has(row.path) || unreadable.some((dir) => isInside(row.path, dir))) continue;
    if (heldSources.some((source) => source.owns(row.path))) {
      held++;
      continue;
    }
    store.docs.deleteSource(row.path);
    store.files.deleteFile(row.path);
  }
  return seen.size + held;
}

function buildCoverage(
  store: Store,
  projectDir: string,
  roots: string[],
  repo: Coverage['repo'],
  /** Undefined when git couldn't be read this time: the count then comes from earlier runs. */
  commits: NewDoc[] | undefined,
  memoryFiles: number,
  tookMs: number,
): Coverage {
  const rows = store.files.all('session').map((r) => ({
    path: r.path,
    present: r.present,
    info: readJson(r.info, isSessionInfo, 'files.info') as SessionInfo,
  }));
  const main = rows.filter((r) => !r.info.subagentOf);
  const included = main.filter((r) => r.info.included);
  const times = included
    .flatMap((r) => [r.info.firstTs, r.info.lastTs])
    .filter((t): t is number => typeof t === 'number');
  const rootKeys = new Set(roots.map(pathKey));
  const excludedSessions: ExcludedSession[] = [];
  const suggestions = new Map<string, string>();
  for (const r of main) {
    if (r.info.included || !r.present) continue;
    const candidates =
      r.info.reason === 'outside-folder'
        ? previousLocationCandidates(r.info.outsidePaths, projectDir).filter((c) => !rootKeys.has(pathKey(c)))
        : [];
    // A session in another project's history folder, with nothing pointing back here, is simply someone else's: not
    // reported. One that was partly in this project (started in a subfolder, then left) is.
    const partlyHere = r.info.cwds.some((c) => roots.some((root) => isInside(c, root)));
    if (!r.info.inProjectDir && candidates.length === 0 && !partlyHere && r.info.reason !== 'excluded-by-user')
      continue;
    excludedSessions.push({
      file: r.path,
      sessionId: r.info.sessionId,
      reason: r.info.reason ?? 'outside-folder',
      outsidePaths: r.info.outsidePaths,
    });
    for (const c of candidates) suggestions.set(pathKey(c), c);
  }
  // Keyed by record types from untrusted files: no prototype, so a type named like an object property (constructor) counts as itself.
  const unknownRecordTypes = Object.create(null) as Record<string, number>;
  const exchangeDrops: NonNullable<Coverage['exchangeDrops']> = [];
  let malformedLines = 0;
  for (const r of rows.filter((x) => x.info.included)) {
    if (r.info.dropped && !r.info.subagentOf) exchangeDrops.push({ sessionId: r.info.sessionId, ...r.info.dropped });
    malformedLines += r.info.malformedLines;
    for (const [k, v] of Object.entries(r.info.unknownTypes)) unknownRecordTypes[k] = (unknownRecordTypes[k] ?? 0) + v;
  }
  const iso = (t: number | undefined): string | undefined => (t === undefined ? undefined : new Date(t).toISOString());
  const offBranch = store.docs.offBranchCommits().size;
  const commitTimes = (commits ?? []).map((c) => c.ts).filter(Number.isFinite);
  const sessions = {
    included: included.filter((r) => r.present).length,
    keptFromDeleted: included.filter((r) => !r.present).length,
    subagentRuns: rows.filter((r) => r.info.subagentOf && r.info.included).length,
    oldest: iso(times.length ? Math.min(...times) : undefined),
    newest: iso(times.length ? Math.max(...times) : undefined),
  };
  return {
    projectDir,
    sessions,
    excludedSessions,
    suggestedPreviousLocations: [...suggestions.values()],
    memoryFiles,
    repo,
    // Long commit messages are stored in several chunks: count commits by their SHA. The count is the checked-out branch's; commits only other local branches hold are reported next to it.
    commits:
      (commits ? new Set(commits.map((c) => c.locator)).size : store.docs.distinctLocators('commit')) - offBranch,
    commitsOtherBranches: offBranch,
    oldestCommit: iso(commitTimes.length ? Math.min(...commitTimes) : undefined),
    unknownRecordTypes,
    exchangeDrops: exchangeDrops.sort((a, b) => a.sessionId.localeCompare(b.sessionId)),
    malformedLines,
    historyAvailable: sessions.included + sessions.keptFromDeleted > 0 || memoryFiles > 0,
    tookMs,
  };
}
