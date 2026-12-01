import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import readline from 'node:readline';
import { encodeProjectPath, isInside, pathKey } from '../paths';
import { redactPatterns } from '../redact';
import { isSecretFile } from '../path-policy';
import { commandPaths, outsidePath } from '../scope';
import type { ScopeOptions } from '../scope';
import { sessionTitleDoc } from '../doc-text';
import { chunkText } from '../text';
import type { DocKind, NewDoc } from '../../types';
import { SECRET_MARK } from './constants';
import { cleanPrompt, ExchangeBuilder } from './exchanges';
import type { DiscoverResult, HistorySource, ParsedSession, SessionFile } from './types';

interface Block {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
}

interface Rec {
  type?: string;
  cwd?: string;
  timestamp?: string;
  uuid?: string;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  isVisibleInTranscriptOnly?: boolean;
  /** Who wrote the prompt: { kind: 'human' } for a person; other kinds are notifications and plugins. */
  origin?: string | { kind?: string };
  turnOrigin?: string;
  promptSource?: string;
  aiTitle?: string;
  customTitle?: string;
  summary?: string;
  message?: { content?: string | Block[] };
}

type Bag = Record<string, unknown>;
const isBag = (v: unknown): v is Bag => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * A transcript line is untrusted text, so a field can hold anything. This keeps only the fields the parser reads, and
 * only when they have the type `Rec` declares; the parser then never meets a wrong type. A field of another type is
 * left out (`dropped`), and the line still counts for its good fields. A JSON null is an absent field, not a wrong one.
 * Returns null when the line is not an object at all.
 */
function toRecord(raw: unknown): { rec: Rec; dropped: boolean } | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const line = raw as Bag;
  let dropped = false;
  const take = <T>(v: unknown, ok: (x: unknown) => x is T): T | undefined => {
    if (v === undefined || v === null) return undefined;
    if (ok(v)) return v;
    dropped = true;
    return undefined;
  };
  const isStr = (x: unknown): x is string => typeof x === 'string';
  const isBool = (x: unknown): x is boolean => typeof x === 'boolean';
  // A flag that says "skip this" or "not typed by a person" fails closed: any present value other than false still
  // sets it, as the truthiness test did before, so a wrong type can never make a record look more indexable.
  const flag = (v: unknown): boolean | undefined => {
    if (v === undefined || v === null) return undefined;
    if (!isBool(v)) dropped = true;
    return v ? true : undefined;
  };

  const narrowBlock = (b: Bag): Block => ({
    type: take(b.type, isStr),
    text: take(b.text, isStr),
    id: take(b.id, isStr),
    name: take(b.name, isStr),
    input: take(b.input, isBag),
    tool_use_id: take(b.tool_use_id, isStr),
    content: b.content,
    is_error: take(b.is_error, isBool),
  });
  // A kind that is present but not a string is not 'human': a sentinel keeps it from reading as a person.
  const originKind = (v: unknown): string | undefined => {
    if (v === undefined) return undefined;
    if (isStr(v)) return v;
    dropped = true;
    return 'unknown';
  };
  const message = take(line.message, isBag);
  const content = take(message?.content, (x): x is string | unknown[] => typeof x === 'string' || Array.isArray(x));
  const blocks =
    typeof content === 'string' || content === undefined
      ? content
      : content.flatMap((b) => {
          if (isBag(b)) return [narrowBlock(b)];
          dropped = true;
          return [];
        });
  const origin = take(line.origin, (x): x is string | { kind?: string } => isStr(x) || isBag(x));
  const rec: Rec = {
    type: take(line.type, isStr),
    cwd: take(line.cwd, isStr),
    timestamp: take(line.timestamp, isStr),
    uuid: take(line.uuid, isStr),
    isMeta: flag(line.isMeta),
    isCompactSummary: flag(line.isCompactSummary),
    isVisibleInTranscriptOnly: flag(line.isVisibleInTranscriptOnly),
    origin: typeof origin === 'string' || origin === undefined ? origin : { kind: originKind(origin.kind) },
    turnOrigin: take(line.turnOrigin, isStr),
    promptSource: take(line.promptSource, isStr),
    aiTitle: take(line.aiTitle, isStr),
    customTitle: take(line.customTitle, isStr),
    summary: take(line.summary, isStr),
    message: message && { content: blocks },
  };
  return { rec, dropped };
}

// Record types that carry no conversation, or only duplicates of it. Anything else unknown is counted.
const SKIPPED_TYPES = new Set([
  'attachment',
  'file-history-snapshot',
  'file-history-delta',
  'queue-operation',
  'bridge-session',
  'atis-latch',
  'last-prompt',
  'api-request',
  'api-request-blob',
  'api-request-shape',
  'cost-state',
  'tools-used',
  'mode',
  'permission-mode',
  'frame-link',
  'artifact-comment-monitor',
  'artifact-autoreact-ledger',
  'system',
]);

/** True when the record says it was not typed by a person: its origin is not human, or a notification, a scheduler or the system wrote it. */
function notTyped(r: Rec): boolean {
  const kind = typeof r.origin === 'string' ? r.origin : r.origin?.kind;
  if (kind !== undefined && kind !== 'human') return true;
  return (
    r.promptSource === 'system' || ['task_notification', 'system', 'peer', 'scheduled'].includes(r.turnOrigin ?? '')
  );
}

const hasText = (content: unknown): boolean =>
  typeof content === 'string'
    ? content.trim() !== ''
    : Array.isArray(content) && content.some((b) => (b as Block)?.type === 'text' && !!(b as Block).text?.trim());

const INPUT_CHARS = 1200;
const RESULT_HEAD = 1500;
const RESULT_TAIL = 500;

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);
const headTail = (s: string): string =>
  s.length <= RESULT_HEAD + RESULT_TAIL ? s : `${s.slice(0, RESULT_HEAD)}\n…\n${s.slice(-RESULT_TAIL)}`;
const stripNoise = (s: string): string => s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as Block[]).map((b) => (b?.type === 'text' ? (b.text ?? '') : `[${b?.type ?? 'item'}]`)).join('\n');
}

// Inputs are redacted before they are clipped: a clip that cuts a key in two would hide it from the key rule.
// Inputs and outputs can be megabytes, but only their start (and an output's end) is kept. Only a window around
// what is kept is redacted; the window is far wider than any key, so a key near a kept edge keeps its markers.
const WINDOW = 8000;
// A cut drops the word it lands in: half a token (half a key) would slip past the redaction rules, and once
// redaction shortens the text before it, could move into the kept part.
const cutHead = (s: string, n: number): string => (s.length > n ? s.slice(0, n).replace(/\S*$/, '') : s);
const cutTail = (s: string, n: number): string => (s.length > n ? s.slice(-n).replace(/^\S*/, '') : s);
const keptWindows = (s: string): string =>
  s.length > 4 * WINDOW ? `${cutHead(s, WINDOW)}\n…\n${cutTail(s, WINDOW)}` : s;

function inputSummary(name: string, input: Record<string, unknown> = {}): string {
  const str = (k: string, keep = INPUT_CHARS): string =>
    typeof input[k] === 'string' ? clip(redactPatterns(cutHead(input[k] as string, keep + WINDOW)), keep) : '';
  const command = str('command');
  if (command) return `$ ${command}`;
  if (name === 'Edit' || name === 'MultiEdit') {
    return `file: ${str('file_path')}\n- ${str('old_string', INPUT_CHARS / 2)}\n+ ${str('new_string', INPUT_CHARS / 2)}`;
  }
  if (name === 'Write') return `file: ${str('file_path')}\n${str('content')}`;
  if (str('file_path')) return `file: ${str('file_path')}`;
  return clip(redactPatterns(cutHead(JSON.stringify(input), INPUT_CHARS + WINDOW)), INPUT_CHARS);
}

/** The secret file or folder a tool call touches, if any: a path argument, or a file named in a shell command. */
function secretTarget(input: Record<string, unknown>): string | undefined {
  for (const k of ['file_path', 'path', 'notebook_path']) {
    const p = input[k];
    if (typeof p === 'string' && (isSecretFile(p) || isSecretFile(`${p}/`))) return p;
  }
  if (typeof input.command === 'string') return input.command.split(/[\s"'<>|;&()]+/).find((t) => t && isSecretFile(t));
  return undefined;
}

/**
 * A line as search tools print it from a never-indexed file: "path:12:text", "path-12-text", "path:text" or a bare
 * path heading. Paths can hold spaces, dashes and digits, so every place one could end is tried.
 */
// Every never-indexed name contains one of these: lines without any skip the per-position path checks.
const SECRET_HINT =
  /\.env|\.pem|\.key|\.p12|\.pfx|keystore|\.jks|\.tf(?:vars|state)|settings\.json|id_(?:rsa|dsa|ecdsa|ed25519)|credentials|secrets\.|rc\b|pgpass|dockercfg|\.(?:ssh|aws|gnupg|kube|docker)/i;

function quotesSecretFile(line: string): boolean {
  const head = line.slice(0, 300);
  if (!SECRET_HINT.test(head)) return false;
  if (isSecretFile(head.trim())) return true;
  for (const m of head.matchAll(/:|-(?=\d)/g)) if (m.index > 1 && isSecretFile(head.slice(0, m.index))) return true;
  return false;
}

/** Tool output that quotes a never-indexed file anywhere is left out whole: search output can show its lines in several layouts. */
const dropSecretOutput = (s: string): string =>
  s.split('\n').some(quotesSecretFile) ? '[output not indexed: it quotes a secret file]' : s;

const OUTSIDE_MARK = '[outside this project: not indexed]';

// Input keys that name files or folders, in Claude Code's tools and in MCP servers (filePath, paths, uri, ...).
const PATH_KEY = /path|file|dir|folder|cwd|uri|root/i;

/**
 * True when a tool call names a file or folder outside the project: any path-like input, Glob's pattern, or a path
 * a shell command reaches. Claude Code's temp folder for the project, or for a folder the session started in
 * (see ScopeOptions), counts as inside. ExitPlanMode only names where Claude Code saved this session's plan.
 */
function touchesOutside(
  name: string,
  input: Record<string, unknown>,
  cwd: string,
  roots: string[],
  scope: ScopeOptions,
): boolean {
  const outside = (p: string): boolean => outsidePath(p.replace(/^file:\/\/\/?/i, ''), cwd, roots, scope);
  if (name !== 'ExitPlanMode') {
    for (const [k, v] of Object.entries(input)) {
      if (!PATH_KEY.test(k) && !(name === 'Glob' && k === 'pattern')) continue;
      for (const p of Array.isArray(v) ? v : [v])
        if (typeof p === 'string' && p && p.length < 1000 && !p.includes('\n') && outside(p)) return true;
    }
  }
  return typeof input.command === 'string' && commandPaths(input.command, cwd).some(outside);
}

/**
 * A tool call and its result. A call on something outside the project keeps only its tool name and description:
 * another folder's content, and output derived from it, never enter this project's index. What a tool read from or
 * wrote to a never-indexed file (.env, keys…) is left out.
 */
function actionText(name: string, input: Record<string, unknown>, result: string, outside: boolean): string {
  const desc = typeof input.description === 'string' ? `: ${input.description}` : '';
  if (outside) return `${name}${desc}\n${OUTSIDE_MARK}`;
  const secret = secretTarget(input);
  if (!secret) return `${name}${desc}\n${inputSummary(name, input)}\n→ ${result}`;
  // A command can carry the file's content itself (echo ... > .env), so it is not shown either.
  const what = typeof input.command === 'string' ? `$ [command touching secret file ${secret}]` : `file: ${secret}`;
  return `${name}${desc}\n${what}\n${SECRET_MARK}`;
}

/** A stored action's input as far as its text shows it: a clipped JSON summary still yields its complete string fields. */
function shownInput(shown: string): Record<string, unknown> {
  if (shown.startsWith('$ ')) return { command: shown.slice(2) };
  if (shown.startsWith('file: ')) return { file_path: shown.slice(6).split('\n')[0] };
  try {
    return JSON.parse(shown) as Record<string, unknown>;
  } catch {
    const out: Record<string, unknown> = {};
    for (const m of shown.matchAll(/"(\w+)":("(?:[^"\\]|\\.)*")/g)) {
      try {
        out[m[1]] = JSON.parse(m[2]);
      } catch {
        // not a complete string
      }
    }
    return out;
  }
}

/**
 * Today's rules for a snippet kept from a session file Claude Code has deleted, which can't be parsed again:
 * thinking blocks go, and an action on something outside the project keeps only its first line.
 */
export function restrictStoredDoc(
  doc: NewDoc,
  cwd: string,
  roots: string[],
  scope: ScopeOptions = {},
): NewDoc | undefined {
  if ((doc.kind as string) === 'thinking') return undefined;
  const nl = doc.text.indexOf('\n');
  const arrow = doc.text.indexOf('\n→ ', nl);
  if (doc.kind !== 'action' || nl < 0 || arrow < 0) return doc; // not an action, or already reduced to a mark
  const head = doc.text.slice(0, nl);
  const outside = touchesOutside(head.split(':')[0], shownInput(doc.text.slice(nl + 1, arrow)), cwd, roots, scope);
  return outside ? { ...doc, text: `${head}\n${OUTSIDE_MARK}` } : doc;
}

function readSubagentMeta(jsonlPath: string): { agentType?: string; description?: string } | undefined {
  try {
    const meta = JSON.parse(readFileSync(jsonlPath.replace(/\.jsonl$/, '.meta.json'), 'utf8')) as Record<
      string,
      unknown
    > | null;
    // The file is untrusted: only a string can be shown as the agent's type or description.
    return {
      agentType: typeof meta?.agentType === 'string' ? meta.agentType : undefined,
      description: typeof meta?.description === 'string' ? meta.description : undefined,
    };
  } catch {
    return undefined;
  }
}

/** The two file system calls `ClaudeCodeSource` makes to find session files. */
export interface SourceFs {
  readdir: typeof readdir;
  stat: typeof stat;
}

/** A folder or file that does not exist (or has a file where a folder should be) is gone; any other error means it is there but cannot be read now. */
const isGone = (err: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '');

/** Claude Code's session history: ~/.claude/projects/<encoded path>/<session>.jsonl (+ subagents, + memory). */
export class ClaudeCodeSource implements HistorySource {
  readonly id = 'claude-code';
  readonly claudeDir: string;

  /** The file system calls discovery makes. Only a test passes its own, to make a folder fail on any system. */
  private readonly fs: SourceFs;

  constructor(claudeDir?: string, fileSystem: SourceFs = { readdir, stat }) {
    this.fs = fileSystem;
    this.claudeDir = claudeDir ?? process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
  }

  private get projectsDir(): string {
    return join(this.claudeDir, 'projects');
  }

  /** Why the history folder could not be read, if it couldn't. A missing folder just means there is no history. */
  async readProblem(): Promise<string | undefined> {
    try {
      await this.fs.readdir(this.projectsDir);
      return undefined;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      return code === 'ENOENT' ? undefined : `could not read ${this.projectsDir} (${code ?? 'unknown error'})`;
    }
  }

  /**
   * History folders named after a root or one of its subfolders. A missing projects folder means no history; any other
   * failure throws, so the sync fails as a whole and no stored session is taken for a deleted one.
   */
  private async candidateDirs(roots: string[]): Promise<{ dir: string; exact: boolean; name: string }[]> {
    let names: string[];
    try {
      names = await this.fs.readdir(this.projectsDir);
    } catch (err) {
      if (isGone(err)) return [];
      throw err;
    }
    const prefixes = roots.map((r) => encodeProjectPath(r).toLowerCase());
    const out: { dir: string; exact: boolean; name: string }[] = [];
    for (const name of names) {
      const lower = name.toLowerCase();
      const exact = prefixes.includes(lower);
      if (exact || prefixes.some((p) => lower.startsWith(`${p}-`)))
        out.push({ dir: join(this.projectsDir, name), exact, name });
    }
    return out;
  }

  /**
   * A folder that is gone has no sessions; a folder that exists but cannot be read is reported in `unreadable`, so its
   * stored sessions are left as they are instead of being taken for deleted ones.
   */
  async discover(roots: string[]): Promise<DiscoverResult> {
    const files: SessionFile[] = [];
    const unreadable: string[] = [];
    const markUnreadable = (dir: string): void => {
      if (!unreadable.includes(dir)) unreadable.push(dir);
    };
    // A file removed after its folder was listed is skipped; any other failure leaves the folder unreadable.
    const addFile = async (dir: string, file: SessionFile): Promise<void> => {
      try {
        const s = await this.fs.stat(file.path);
        files.push({ ...file, size: s.size, mtimeMs: s.mtimeMs });
      } catch (err) {
        if (!isGone(err)) markUnreadable(dir);
      }
    };
    for (const { dir, exact, name: folderName } of await this.candidateDirs(roots)) {
      let entries;
      try {
        entries = await this.fs.readdir(dir, { withFileTypes: true });
      } catch (err) {
        if (!isGone(err)) markUnreadable(dir);
        continue;
      }
      for (const e of entries) {
        if (e.isFile() && e.name.endsWith('.jsonl')) {
          const path = join(dir, e.name);
          await addFile(dir, {
            path,
            sessionId: e.name.slice(0, -6),
            inProjectDir: exact,
            folderName,
            size: 0,
            mtimeMs: 0,
          });
        } else if (e.isDirectory() && e.name !== 'memory') {
          const subDir = join(dir, e.name, 'subagents');
          let subs: string[];
          try {
            subs = await this.fs.readdir(subDir);
          } catch (err) {
            if (!isGone(err)) markUnreadable(subDir);
            continue;
          }
          for (const f of subs.filter((x) => x.endsWith('.jsonl'))) {
            await addFile(subDir, {
              path: join(subDir, f),
              sessionId: f.slice(0, -6),
              subagentOf: e.name,
              inProjectDir: exact,
              folderName,
              size: 0,
              mtimeMs: 0,
            });
          }
        }
      }
    }
    return { files, unreadable };
  }

  /** A stored session file belongs to this source when it sits under the Claude config folder. */
  owns(path: string): boolean {
    return isInside(path, this.claudeDir);
  }

  restrictStored(doc: NewDoc, cwd: string, roots: string[], scope: { sharedNames?: string[] }): NewDoc | undefined {
    return restrictStoredDoc(doc, cwd, roots, scope);
  }

  /** Memory notes belong to the history folder named exactly after a root; subfolder folders are not trusted for memory. */
  async memoryDirs(roots: string[]): Promise<string[]> {
    return (await this.candidateDirs(roots))
      .filter((c) => c.exact)
      .map((c) => join(c.dir, 'memory'))
      .filter((d) => existsSync(d));
  }

  /** `roots` are the project's folders: a tool call on anything outside them keeps only its name and description. */
  async parse(file: SessionFile, roots: string[], opts: { sharedNames?: string[] } = {}): Promise<ParsedSession> {
    const docs: NewDoc[] = [];
    const cwds = new Map<string, string>();
    // Keyed by record types from untrusted files: no prototype, so a type named like an object property (constructor) counts as itself.
    const unknownTypes = Object.create(null) as Record<string, number>;
    const pending = new Map<
      string,
      { name: string; input: Record<string, unknown>; ts: number; locator: string; outside: boolean }
    >();
    let cwd = roots[0] ?? '';
    const sessionDirs: string[] = []; // folders inside the project this session worked in: their temp folders are its own
    const scope: ScopeOptions = {
      sessionDirs,
      sessionIds: [file.sessionId, ...(file.subagentOf ? [file.subagentOf] : [])],
      sharedNames: opts.sharedNames,
    };
    let malformedLines = 0;
    let firstTs: number | undefined;
    let lastTs: number | undefined;
    let aiTitle: string | undefined;
    let customTitle: string | undefined;
    const prefix = file.subagentOf ? `${file.subagentOf}/${file.sessionId}` : file.sessionId;
    // Redacted before chunking, so a chunk boundary can't split a key away from its markers.
    const push = (kind: DocKind, text: string, ts: number, locator: string): void => {
      for (const c of chunkText(redactPatterns(text))) docs.push({ kind, source: file.path, locator, ts, text: c });
    };

    // Subagent runs produce no exchanges.
    const builder = file.subagentOf ? undefined : new ExchangeBuilder();
    // One typed prompt per user record: its text blocks are cleaned and joined, so a locator names one exchange.
    const feedPrompt = (raws: string[], locator: string, ts: number, typedByPerson = true): void => {
      if (!builder) return;
      if (!typedByPerson) {
        if (raws.some((raw) => raw.trim())) {
          builder.drops.nonHuman += 1;
          builder.detach();
        }
        return;
      }
      const texts: string[] = [];
      let removed: string[] = [];
      let before = false; // the marker came before any typed text: it ended the previous exchange
      let after = false;
      for (const raw of raws) {
        const c = cleanPrompt(raw);
        removed = [...removed, ...c.removed];
        if (!c.interrupted && c.text) texts.push(c.text);
        else if (c.interrupted) {
          if (texts.length) after = true;
          else before = true;
        }
      }
      if (before) builder.interrupted();
      if (texts.length) builder.userPrompt(texts.join('\n\n'), locator, ts);
      else if (removed.length && !before && !after) {
        // Everything in the record was injected. A notification or continuation also ends the open exchange: what the assistant says next answers it.
        builder.drops.injected += 1;
        if (removed.includes('task-notification') || removed.includes('continuation')) builder.detach();
      }
      if (after) builder.interrupted();
    };

    const rl = readline.createInterface({
      input: createReadStream(file.path, { encoding: 'utf8' }),
      crlfDelay: Infinity,
    });
    for await (const line of rl) {
      if (!line.trim()) continue;
      let narrowed: ReturnType<typeof toRecord>;
      try {
        narrowed = toRecord(JSON.parse(line));
      } catch {
        malformedLines++;
        continue;
      }
      if (!narrowed) {
        malformedLines++;
        continue;
      }
      if (narrowed.dropped) malformedLines++;
      const r = narrowed.rec;
      if (r.cwd) {
        const recCwd = r.cwd;
        const key = pathKey(recCwd);
        if (!cwds.has(key)) {
          cwds.set(key, recCwd);
          if (roots.some((root) => isInside(recCwd, root))) sessionDirs.push(recCwd);
        }
        cwd = r.cwd;
      }
      const parsed = Date.parse(r.timestamp ?? '');
      if (!Number.isNaN(parsed)) {
        firstTs = Math.min(firstTs ?? parsed, parsed);
        lastTs = Math.max(lastTs ?? parsed, parsed);
      }
      const ts = Number.isNaN(parsed) ? (lastTs ?? file.mtimeMs) : parsed;
      const loc = `${prefix}#${r.uuid ?? ''}`;
      const content = r.message?.content;

      switch (r.type) {
        case 'user': {
          if (r.isCompactSummary) {
            if (typeof content === 'string') push('summary', content, ts, loc);
            break;
          }
          if (r.isVisibleInTranscriptOnly) {
            if (builder && hasText(content)) {
              builder.drops.injected += 1;
              builder.detach();
            }
            break;
          }
          if (r.isMeta) {
            if (builder && hasText(content)) builder.drops.expansion += 1;
            break;
          }
          const typedByPerson = !notTyped(r);
          if (typeof content === 'string') {
            const t = stripNoise(content);
            if (t) push('message', `User: ${t}`, ts, loc);
            feedPrompt([content], loc, ts, typedByPerson);
            break;
          }
          const typed: string[] = [];
          for (const b of Array.isArray(content) ? content : []) {
            if (b.type === 'text' && b.text) {
              const t = stripNoise(b.text);
              if (t) push('message', `User: ${t}`, ts, loc);
              typed.push(b.text);
            } else if (b.type === 'tool_result' && b.tool_use_id) {
              const use = pending.get(b.tool_use_id);
              pending.delete(b.tool_use_id);
              const raw = resultText(b.content);
              builder?.toolResult(use?.name ?? 'Tool', use?.input ?? {}, raw, !!b.is_error, loc, ts);
              const result = `${b.is_error ? '[error] ' : ''}${headTail(redactPatterns(keptWindows(dropSecretOutput(resultText(b.content)))))}`;
              docs.push({
                kind: 'action',
                source: file.path,
                locator: use?.locator ?? loc,
                ts: use?.ts ?? ts,
                text: actionText(use?.name ?? 'Tool', use?.input ?? {}, result, use?.outside ?? false),
              });
            }
          }
          feedPrompt(typed, loc, ts, typedByPerson);
          break;
        }
        case 'assistant':
          for (const b of Array.isArray(content) ? content : []) {
            if (b.type === 'text' && b.text) {
              push('message', `Assistant: ${b.text}`, ts, loc);
              builder?.assistantText(b.text, loc, ts);
            } else if (b.type === 'tool_use' && b.id) {
              const input = b.input ?? {};
              builder?.toolUse(b.name ?? 'Tool', input, loc, ts);
              pending.set(b.id, {
                name: b.name ?? 'Tool',
                input,
                ts,
                locator: loc,
                outside: touchesOutside(b.name ?? 'Tool', input, cwd, roots, scope),
              });
            }
          }
          break;
        case 'summary':
          if (r.summary !== undefined) push('summary', r.summary, ts, loc);
          break;
        case 'ai-title':
          if (r.aiTitle) aiTitle = r.aiTitle;
          break;
        case 'custom-title':
          if (r.customTitle) customTitle = r.customTitle;
          break;
        default: {
          const t = r.type ?? '(none)';
          if (!SKIPPED_TYPES.has(t)) unknownTypes[t] = (unknownTypes[t] ?? 0) + 1;
        }
      }
    }

    for (const use of pending.values()) {
      docs.push({
        kind: 'action',
        source: file.path,
        locator: use.locator,
        ts: use.ts,
        text: actionText(use.name, use.input, '(no result recorded)', use.outside),
      });
    }
    const title = customTitle ?? aiTitle;
    if (title)
      docs.push({ kind: 'title', source: file.path, ...sessionTitleDoc(prefix, title), ts: lastTs ?? file.mtimeMs });
    const meta = file.subagentOf ? readSubagentMeta(file.path) : undefined;
    if (meta?.description) {
      docs.push({
        kind: 'title',
        source: file.path,
        locator: `${prefix}#meta`,
        ts: firstTs ?? file.mtimeMs,
        text: `Subagent (${meta.agentType ?? 'agent'}): ${meta.description}`,
      });
    }
    return {
      sessionId: file.sessionId,
      docs,
      cwds: [...cwds.values()],
      firstTs,
      lastTs,
      title,
      unknownTypes,
      malformedLines,
      exchanges: builder?.finish() ?? [],
      exchangeDrops: builder ? { ...builder.drops } : undefined,
    };
  }
}
