/**
 * Clean "exchanges": what the developer typed and what the assistant visibly replied. Thinking, ordinary tool calls
 * and tool results never enter one. All text is untrusted data: it is only stored, never executed or followed.
 */
export interface Exchange {
  /** 0-based order inside the session. */
  seq: number;
  /** When the prompt was typed. */
  ts: number;
  /** "<sessionId>#<recordUuid>" of the prompt; unique inside a session. */
  userLocator: string;
  /** Locator of the last reply text record, '' when there is no reply. */
  replyLocator: string;
  userText: string;
  /** Visible assistant text after the last tool call. */
  replyText: string;
  /** Earlier visible assistant text, joined with blank lines. */
  progressText: string;
  /**
   * 'interrupted' | 'choice' | 'plan-approved' | 'plan-rejected' | 'pasted'. A `pasted` prompt is typed lines, then a
   * line holding PASTE_MARK, then the pasted material (cut to PASTE_KEEP characters once stored).
   */
  flags: string[];
}

/** Records and exchanges left out of a session's exchanges, by rule (counts only). */
export interface ExchangeDrops {
  /** Records that held only injected blocks (notifications, notices, command output, continuation notices). */
  injected: number;
  /** Records the harness marks as not typed by a person (their origin or prompt source). */
  nonHuman: number;
  /** Prompts a slash command expanded into (the command itself is kept). */
  expansion: number;
  /** Exchanges of a one-shot automated session. */
  automated: number;
}
export const noDrops = (): ExchangeDrops => ({ injected: 0, nonHuman: 0, expansion: 0, automated: 0 });

/** A line that ends the typed part of a pasted prompt and starts the pasted material. */
export const PASTE_MARK = '[pasted material, cut to its first 1500 characters:]';
export const PASTE_KEEP = 1500;
/** A prompt must be longer than this, and mostly lines of code, diff or log, to count as pasted. */
export const PASTE_MIN_CHARS = 2000;
export const PASTE_MIN_SHARE = 0.7;

export const USER_CAP = 8000;
export const REPLY_CAP = 8000;
export const PROGRESS_CAP = 2000;

/** Cuts to at most `n` characters, dropping the word the cut lands in. */
export function clipWords(s: string, n: number): string {
  if (s.length <= n) return s;
  let cut = s.slice(0, n);
  const lastCode = (x: string): number => x.charCodeAt(x.length - 1);
  if (/\S/.test(s[n])) {
    const trimmed = cut.replace(/\S+$/, '');
    if (trimmed) cut = trimmed;
  }
  // Never end between the two halves of a surrogate pair.
  if (cut && lastCode(cut) >= 0xd800 && lastCode(cut) <= 0xdbff) cut = cut.slice(0, -1);
  return cut.trimEnd();
}

/** The prompt without its pasted material: what the developer typed. */
export function typedText(e: Pick<Exchange, 'userText' | 'flags'>): string {
  if (!e.flags.includes('pasted')) return e.userText;
  const at = e.userText.indexOf(PASTE_MARK);
  return at < 0 ? e.userText : e.userText.slice(0, at);
}

/** Cuts a pasted prompt's material to its first PASTE_KEEP characters. Runs after redaction, so a cut cannot split a key. */
function capPaste(e: Exchange): string {
  const at = e.flags.includes('pasted') ? e.userText.indexOf(PASTE_MARK) : -1;
  if (at < 0) return e.userText;
  const paste = e.userText.slice(at + PASTE_MARK.length).replace(/^\r?\n/, '');
  return `${e.userText.slice(0, at)}${PASTE_MARK}\n${clipWords(paste, PASTE_KEEP)}`;
}

export const capExchange = (e: Exchange): Exchange => ({
  ...e,
  userText: clipWords(capPaste(e), USER_CAP),
  replyText: clipWords(e.replyText, REPLY_CAP),
  progressText: clipWords(e.progressText, PROGRESS_CAP),
});

const tag = (s: string, name: string): string | undefined =>
  new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(s)?.[1].trim();

/** Blocks the harness injects wherever they sit in a prompt. */
const INJECTED_ANYWHERE = ['system-reminder', 'local-command-stdout', 'local-command-stderr', 'local-command-caveat'];
/** Blocks the harness injects as whole lines: a typed sentence that merely names the tag (mid-line) is left alone. */
const INJECTED_AT_LINE_START = [
  'system-notice',
  'task-notification',
  'browser_instruction',
  'ide_opened_file',
  'ide_selection',
  'ide_diagnostics',
  'user-prompt-submit-hook',
];
const blockRe = (name: string, lineStart: boolean): RegExp =>
  new RegExp(`${lineStart ? '^[ \\t]*' : ''}<${name}(?:\\s[^>]*)?>[\\s\\S]*?</${name}>`, lineStart ? 'gm' : 'g');
const INJECTED_RES: Array<{ name: string; re: RegExp }> = [
  ...INJECTED_ANYWHERE.map((name) => ({ name, re: blockRe(name, false) })),
  ...INJECTED_AT_LINE_START.map((name) => ({ name, re: blockRe(name, true) })),
];
const CONTINUATION = /^This session is being continued from a previous conversation/;

/**
 * The text of a typed prompt without what the harness injected. `removed` names the kinds of block taken out (a
 * continuation notice counts as one), `interrupted` is true for Claude Code's interruption marker. A slash command
 * keeps its name and the arguments typed; the text it expands into arrives in its own record and is not kept.
 */
export function cleanPrompt(raw: string): { text: string; interrupted: boolean; removed: string[] } {
  const removed: string[] = [];
  let s = raw;
  for (const { name, re } of INJECTED_RES) {
    const next = s.replace(re, '');
    if (next !== s) removed.push(name);
    s = next;
  }
  s = s.trim();
  if (s.startsWith('[Request interrupted by user')) return { text: '', interrupted: true, removed };
  if (CONTINUATION.test(s)) return { text: '', interrupted: false, removed: [...removed, 'continuation'] };
  const name = tag(s, 'command-name');
  if (name) return { text: `${name} ${tag(s, 'command-args') ?? ''}`.trim(), interrupted: false, removed };
  // Command wrappers without a name carry nothing typed; the paste wrapper's tags go, its content stays (it is marked as pasted).
  s = s
    .replace(/<command-(?:message|args)>[\s\S]*?<\/command-(?:message|args)>/g, '')
    .replace(/^[ \t]*<\/?pasted_content(?:\s[^>]*)?>[ \t]*$/gm, '');
  return { text: s.trim(), interrupted: false, removed };
}

const DIFF_HEAD = /^(?:diff --git |index [0-9a-f]{6,}\.\.[0-9a-f]+|@@ .*@@|\+\+\+ |--- (?:a\/|\/dev\/null|b\/))/;
const LOG_LINE =
  /^\s*(?:\[?\d{4}-\d{2}-\d{2}[T ]\d|\[?\d{2}:\d{2}:\d{2}|(?:ERROR|WARN|WARNING|INFO|DEBUG|TRACE|FATAL)\b|at \S+ \(|at \S+:\d+|Traceback |File ".*", line \d+|\$ |>>> |npm (?:ERR|WARN)|PS [A-Za-z]:\\)/;
const CODE_START =
  /^\s*(?:import|export|const|let|var|function|class|interface|type|def|return|public|private|package|using|from|#include)\b/;

/** True for a line that looks like code, a diff or a log. */
function pasteLike(line: string): boolean {
  if (DIFF_HEAD.test(line) || LOG_LINE.test(line)) return true;
  if (/^[+-]\S/.test(line) || /^[+-][ \t]+.*[;{}()=<>[\]]/.test(line)) return true;
  if (/^(?:\t|\s{2,})\S/.test(line) && !/^\s+(?:[-*•]|\d+[.)])\s/.test(line)) return true;
  if (/[;{}]\s*$/.test(line) || /=>|::|->|\(\)/.test(line)) return true;
  return CODE_START.test(line) && /[;{}()=:]/.test(line);
}

/** A line of prose someone typed: five words or more, ending like a sentence. */
const sentenceLike = (line: string): boolean => line.trim().split(/\s+/).length >= 5 && /[.?!]\s*$/.test(line.trim());

/**
 * Splits a prompt that is mostly pasted material: longer than PASTE_MIN_CHARS, with at least PASTE_MIN_SHARE of its
 * non-blank characters on lines of code, diff or log. The pasted part runs from the first such line to the last; what
 * lies before and after is typed, and so are sentences and runs of prose lines between pasted blocks. Null for any other prompt.
 */
export function splitPaste(text: string): { typed: string; paste: string } | null {
  if (text.length <= PASTE_MIN_CHARS) return null;
  const lines = text.split(/\r?\n/);
  const like = lines.map((l) => (l.trim() ? pasteLike(l) : null));
  let total = 0;
  let pasted = 0;
  like.forEach((v, i) => {
    if (v === null) return;
    total += lines[i].length;
    if (v) pasted += lines[i].length;
  });
  if (total === 0 || pasted / total < PASTE_MIN_SHARE) return null;
  const first = like.indexOf(true);
  const last = like.lastIndexOf(true);
  // Inside the pasted range, lines that are plainly typed stay typed: a sentence, or two or more prose lines in a row.
  const typedIn = new Set<number>();
  for (let i = first; i <= last;) {
    if (like[i] !== false) {
      i++;
      continue;
    }
    let end = i;
    let count = 0;
    for (let k = i; k <= last && like[k] !== true; k++) {
      end = k;
      if (like[k] === false) count++;
    }
    for (let k = i; k <= end; k++) if (like[k] === false && (count >= 2 || sentenceLike(lines[k]))) typedIn.add(k);
    i = end + 1;
  }
  const typed = [
    ...lines.slice(0, first),
    ...lines.slice(first, last + 1).filter((_, k) => typedIn.has(first + k)),
    ...lines.slice(last + 1),
  ]
    .join('\n')
    .trim();
  const paste = lines
    .slice(first, last + 1)
    .filter((_, k) => !typedIn.has(first + k))
    .join('\n');
  return { typed, paste };
}

/** A diff, as a person would paste it for review. */
const DIFF_TEXT = /^(?:diff --git |@@ .*@@)/m;

interface Draft {
  ex: Exchange;
  pending: Array<{ text: string; locator: string }>;
  progress: string[];
  toolLocator: string;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function askedText(input: Record<string, unknown>): string {
  const qs = Array.isArray(input.questions) ? (input.questions as Array<Record<string, unknown>>) : [];
  return qs
    .map((q) => {
      const labels = (Array.isArray(q?.options) ? (q.options as unknown[]) : [])
        .map((o) => (typeof o === 'string' ? o : str((o as Record<string, unknown>)?.label)))
        .filter(Boolean);
      return `Asked: ${str(q?.question)} Options: ${labels.join(' | ')}`;
    })
    .join('\n');
}

/** Feeds on a session's records in order and yields its exchanges. */
export class ExchangeBuilder {
  private readonly done: Exchange[] = [];
  private open?: Draft;
  private readonly used = new Set<string>();
  /** True once the session shows any assistant work: visible text or a tool call. */
  private worked = false;
  readonly drops: ExchangeDrops = noDrops();

  /** A mostly pasted prompt is kept as its typed lines, a marker line, then the paste (cut later, after redaction). */
  userPrompt(text: string, locator: string, ts: number): void {
    this.close();
    const split = splitPaste(text);
    if (split)
      this.start(`${split.typed ? `${split.typed}\n\n` : ''}${PASTE_MARK}\n${split.paste}`, locator, ts, ['pasted']);
    else this.start(text, locator, ts, []);
  }

  /** A record that was not typed by a person: what the assistant says next is not a reply to the open exchange. */
  detach(): void {
    this.close();
  }

  assistantText(text: string, locator: string, _ts: number): void {
    if (text.trim()) this.worked = true;
    if (this.open && text.trim()) this.open.pending.push({ text, locator });
  }

  toolUse(_name: string, _input: Record<string, unknown>, locator: string, _ts: number): void {
    this.worked = true;
    if (!this.open) return;
    this.flushPending(this.open);
    this.open.toolLocator = locator;
  }

  toolResult(
    name: string,
    input: Record<string, unknown>,
    result: string,
    isError: boolean,
    locator: string,
    ts: number,
  ): void {
    if (name === 'AskUserQuestion' && !isError) {
      const toolLocator = this.open?.toolLocator ?? '';
      if (this.open) {
        this.flushPending(this.open);
        this.open.ex.replyText = askedText(input);
        this.open.ex.replyLocator = toolLocator;
      }
      this.close(true);
      this.start(`Chose: ${result.trim()}`, locator, ts, ['choice']);
    } else if (name === 'ExitPlanMode') {
      const toolLocator = this.open?.toolLocator ?? '';
      if (this.open) {
        this.flushPending(this.open);
        this.open.ex.replyText = `Proposed plan:\n${str(input.plan)}`;
        this.open.ex.replyLocator = toolLocator;
      }
      this.close(true);
      if (isError) this.start(`Rejected the plan: ${result.trim()}`, locator, ts, ['plan-rejected']);
      else this.start('Approved the plan.', locator, ts, ['plan-approved']);
    }
  }

  interrupted(): void {
    if (this.open && !this.open.ex.flags.includes('interrupted')) this.open.ex.flags.push('interrupted');
  }

  /**
   * A session with exactly one exchange is an automated one-shot when the assistant did nothing visible, or when that
   * one prompt is pasted material or a diff: it yields no exchanges.
   */
  finish(): Exchange[] {
    this.close();
    if (this.done.length === 1) {
      const only = this.done[0];
      if (!this.worked || only.flags.includes('pasted') || DIFF_TEXT.test(only.userText)) {
        this.done.length = 0;
        this.drops.automated += 1;
      }
    }
    return this.done;
  }

  private start(text: string, rawLocator: string, ts: number, flags: string[]): void {
    // A later exchange citing the same record (or a record without an id) gets a suffix, so every locator is distinct.
    let locator = rawLocator;
    for (let k = 2; this.used.has(locator); k++) locator = `${rawLocator}~${k}`;
    this.used.add(locator);
    this.open = {
      ex: {
        seq: this.done.length,
        ts,
        userLocator: locator,
        replyLocator: '',
        userText: text,
        replyText: '',
        progressText: '',
        flags,
      },
      pending: [],
      progress: [],
      toolLocator: '',
    };
  }

  private flushPending(d: Draft): void {
    for (const p of d.pending) d.progress.push(p.text);
    d.pending = [];
  }

  /** `keepReply`: the reply was set by the caller (a question or plan), and pending text has already gone to progress. */
  private close(keepReply = false): void {
    const d = this.open;
    if (!d) return;
    if (!keepReply && d.pending.length) {
      d.ex.replyText = d.pending.map((p) => p.text).join('\n\n');
      d.ex.replyLocator = d.pending[d.pending.length - 1].locator;
    }
    d.ex.progressText = d.progress.join('\n\n');
    this.done.push(d.ex);
    this.open = undefined;
  }
}
