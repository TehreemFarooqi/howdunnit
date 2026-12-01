import type { lintSource } from '@secretlint/core';
import type { NewDoc } from '../types';

// secretlint is loaded when a text is first scanned (indexing or a preparation run), not when this module is imported, so the app does
// not pay for it at startup. `preloadRedaction` lets the app load it after the main window has shown.
// The recommended preset without its comment filter: a "secretlint-disable" comment in one document would
// otherwise switch scanning off for every document after it in the same batch.
interface Secretlint {
  lintSource: typeof lintSource;
  config: { rules: { id: string; rule: unknown }[] };
}
let secretlint: Promise<Secretlint> | undefined;
function loadSecretlint(): Promise<Secretlint> {
  secretlint ??= (async () => {
    const [{ lintSource }, { rules: recommendedRules }] = await Promise.all([
      import('@secretlint/core'),
      import('@secretlint/secretlint-rule-preset-recommend'),
    ]);
    const rules = recommendedRules
      .filter((rule) => rule.meta.id !== '@secretlint/secretlint-rule-filter-comments')
      .map((rule) => ({ id: rule.meta.id, rule }));
    return { lintSource, config: { rules } };
  })();
  // A failed load is not kept: the next scan tries again, and a scan that cannot load secretlint fails rather than passing text unscanned.
  secretlint.catch(() => (secretlint = undefined));
  return secretlint;
}

/** Loads secretlint ahead of the first scan. A local module load: no network. A failure is the caller's to ignore: the scan that needs it fails and says so. */
export async function preloadRedaction(): Promise<void> {
  await loadSecretlint();
}

interface Rule {
  name: string;
  re: RegExp;
  /** Keep the first capture group (a label such as "Bearer ") and redact only the value after it. */
  keepLabel?: boolean;
  /** Redact only matches passing this check (a rejected match is kept as it is). */
  test?: (match: string) => boolean;
}

/**
 * A label such as "API_KEY=" followed by a value, redacted only when the value passes `test`. Labels are found
 * first and values read with a bounded sticky regex, so a rejected value never hides a later label and nothing
 * is rescanned per label. Single-regex versions of these rules either let a secret through or went quadratic.
 */
interface LabelRule {
  name: string;
  /** Global; starts at the credential word (the name before it is kept as it is), bounded after it. */
  label: RegExp;
  /** Sticky and bounded: the part of the value that is tested. */
  value: RegExp;
  /** Sticky: how far the redaction of an accepted value runs. */
  rest: RegExp;
  test: (value: string, label: string) => boolean;
}

/** The redaction marker, `[REDACTED:<rule id>]`. Rule ids may hold digits (secretlint has `1password`). The one definition: other code that must recognise a marker imports it. A path that already holds a marker is treated as a credential path by `pathVerdicts`. */
export const REDACTION_MARK = /\[REDACTED:[a-z0-9-]+\]/;
const WHOLE_MARK = new RegExp(`^${REDACTION_MARK.source}$`);

// Patterns secretlint's recommended preset misses or that we want to catch by shape.
const PATTERNS: Rule[] = [
  // A key cut off before its END line (a half paste, a clipped output) is redacted to the end of the text.
  {
    name: 'private-key',
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
  },
  // Three or more whole lines of base64 mixing capitals, lower case and digits: a key body whose BEGIN line is
  // elsewhere. Lower-case hex such as commit hashes has no capitals and stays.
  {
    name: 'private-key',
    re: /^(?:[A-Za-z0-9+/]{40,100}={0,2}\r?(?:\n|$)){3,}/gm,
    test: (m) => /[A-Z]/.test(m) && /[a-z]/.test(m) && /\d/.test(m),
  },
  // No word boundary on these: a token wrapped in underscores or glued to an identifier ("_xoxb-..._") is still a token.
  { name: 'slack-token', re: /xox[abeoprs]-[A-Za-z0-9-]{10,}/g },
  { name: 'slack-webhook', re: /hooks\.slack\.com\/services\/[A-Za-z0-9/]+/g },
  { name: 'npm-token', re: /npm_[A-Za-z0-9]{30,}/g },
  { name: 'sendgrid-key', re: /SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g },
  { name: 'aws-access-key', re: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  { name: 'api-key', re: /\bsk-[A-Za-z0-9_-]{20,}/g },
  // Google API keys: neither our labels nor secretlint's preset catch one written without a label.
  { name: 'api-key', re: /\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/g },
  { name: 'github-token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/g },
  // Starts only where a run of token characters starts: "eyJ-eyJ-..." would otherwise backtrack quadratically.
  { name: 'jwt', re: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  {
    name: 'auth-header',
    re: /(\b(?:Bearer|Token|Basic)\s+)(?=[A-Za-z0-9._~+/=-]*\d)[A-Za-z0-9._~+/=-]{16,}/g,
    keepLabel: true,
  },
  // Anchored on "://" (any scheme, however long). The password runs to the last '@' before the host, so a raw
  // '@' inside it is covered too.
  { name: 'url-credentials', re: /(:\/\/[^/\s:@]+:)[^\s/]+(?=@)/g, keepLabel: true },
  {
    name: 'connection-string',
    re: /(\b(?:AccountKey|SharedAccessKey|Password|Pwd)\s*=\s*)[^;"'\s]{4,}/gi,
    keepLabel: true,
  },
  // Entra ID (Azure AD) client secrets: three characters, a digit and "Q~", then 31-34 more.
  { name: 'client-secret', re: /(?<![\w~.-])[\w~.-]{3}\dQ~[\w~.-]{31,34}(?![\w~.-])/g },
  // Azure SAS: the signature in a shared-access URL or a SharedAccessSignature connection setting.
  { name: 'sas-signature', re: /([?&]sig=|\bSharedAccessSignature\s*=\s*)[^&;"'\s]{16,}/gi, keepLabel: true },
];

const LABELLED: LabelRule[] = [
  {
    // Any value with a digit, quoted or not. Without a digit an unquoted value stays: `const token = process.env.API_TOKEN`.
    name: 'assignment',
    label:
      /(?:api[_-]?key|secret|token|passw(?:or)?d|private[_-]?key|access[_-]?key|client[_-]?secret)[A-Za-z0-9_]{0,32}["']?\s*[:=]\s*["']?/gi,
    value: /[^\s"',;()]{8,512}/y,
    rest: /[^\s"',;()]*/y,
    test: (v) => /\d/.test(v),
  },
  {
    // A quoted value under a credential name, digits or not. If the name ends in the word ("SqlPassword": "...",
    // SECRET_KEY = "...") anything goes; with more after it (db_password_prod) the value must be one unbroken token
    // of 8+ characters, so tokenize='porter unicode61 ...' stays.
    name: 'assignment',
    label:
      /(?:passw(?:or)?d|pwd|pass|secret|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|token|credentials?)[A-Za-z0-9_]{0,32}["']?\s*[:=]\s*["']/gi,
    value: /[^"'\r\n]{4,512}/y,
    rest: /[^"'\r\n]*/y,
    test: (v, label) =>
      /(?:passw(?:or)?d|pwd|pass|secret|api[_-]?key|apikey|access[_-]?key|private[_-]?key|secret[_-]?key|client[_-]?secret|token|credentials?)["']?\s*[:=]\s*["']$/i.test(
        label,
      ) ||
      (v.length >= 8 && !/\s/.test(v)),
  },
  {
    // Environment-style lines: upper-case names ending in a credential word (SESSION_SECRET=..., export SMTP_PASS=...).
    name: 'assignment',
    label:
      /^[ \t]*(?:export[ \t]+|set[ \t]+)?[A-Z0-9_]{0,64}(?:PASSWORD|PASSWD|PASS|PWD|SECRET|TOKEN|KEY|CREDENTIALS?)[ \t]*=[ \t]*/gm,
    value: /[^\s"']{4,512}/y,
    rest: /[^\s"']*/y,
    test: () => true,
  },
  {
    // Command-line credentials: --password value, --token=value (but not --password-stdin).
    name: 'cli-credential',
    label:
      /(?<=^|\s)--(?:password|passwd|pwd|secret|client-secret|token|api-key|apikey|access-token|auth-token|sas-token)(?:[ \t]+|=)["']?/gim,
    value: /[^\s"']{6,512}/y,
    rest: /[^\s"']*/y,
    test: (v) => !v.startsWith('-'),
  },
  {
    // -p is a password only when its value mixes three kinds of character: mkdir -p src and ssh -p 2222 stay.
    name: 'cli-credential',
    label: /(?<=^|\s)-p[ \t]+["']?/gm,
    value: /[^\s"']{8,512}/y,
    rest: /[^\s"']*/y,
    test: (v) => [/[A-Z]/, /[a-z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(v)).length >= 3,
  },
  {
    // Any label containing "key" whose value looks random: 32+ characters mixing upper case, lower case and digits.
    // IDs such as GUIDs (no upper case) and long names stay searchable.
    name: 'key-assignment',
    label: /[Kk][Ee][Yy][A-Za-z0-9_]{0,32}["']?\s*[:=]\s*["']?/g,
    value: /[A-Za-z0-9+/=_-]{32,512}/y,
    rest: /[A-Za-z0-9+/=_-]*/y,
    test: (v) => /[A-Z]/.test(v) && /[a-z]/.test(v) && /\d/.test(v),
  },
];

function redactLabelled(text: string, r: LabelRule): string {
  let out = '';
  let last = 0;
  r.label.lastIndex = 0;
  for (let m = r.label.exec(text); m; m = r.label.exec(text)) {
    const start = m.index + m[0].length;
    r.value.lastIndex = start;
    const v = r.value.exec(text);
    // Nothing consumed on a miss: a later label inside this value is still tried. A value that is exactly one
    // marker was redacted by an earlier rule; anything after a marker is still checked.
    if (!v || WHOLE_MARK.test(v[0]) || !r.test(v[0], m[0])) continue;
    r.rest.lastIndex = start;
    r.rest.exec(text);
    out += `${text.slice(last, start)}[REDACTED:${r.name}]`;
    last = r.rest.lastIndex;
    r.label.lastIndex = last;
  }
  return out + text.slice(last);
}

const newlines = (s: string): string => '\n'.repeat(s.split('\n').length - 1);

/** Our own patterns. A redacted span keeps its line breaks, so line numbers in a file stay right. */
export function redactPatterns(text: string): string {
  let s = text;
  for (const { name, re, keepLabel, test } of PATTERNS) {
    s = s.replace(re, (...m: unknown[]) => {
      const all = String(m[0]);
      if (test && !test(all)) return all;
      const label = keepLabel ? String(m[1]) : '';
      return `${label}[REDACTED:${name}]${newlines(all.slice(label.length))}`;
    });
  }
  for (const r of LABELLED) s = redactLabelled(s, r);
  return s;
}

async function secretlintRedact(text: string): Promise<string> {
  const { lintSource, config } = await loadSecretlint();
  const { messages } = await lintSource({
    source: { content: text, filePath: 'doc.txt', contentType: 'text' },
    options: { config: config as never, noPhysicFilePath: true },
  });
  if (!messages.length) return text;
  const ranges = messages
    .map((m) => ({ a: m.range[0], b: m.range[1], id: m.ruleId.replace('@secretlint/secretlint-rule-', '') }))
    .sort((x, y) => x.a - y.a);
  const merged: typeof ranges = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r.a <= last.b) last.b = Math.max(last.b, r.b);
    else merged.push({ ...r });
  }
  let s = text;
  // A redacted span keeps its line breaks, so line numbers in a file stay exact.
  for (const r of merged.reverse())
    s = `${s.slice(0, r.a)}[REDACTED:${r.id}]${newlines(s.slice(r.a, r.b))}${s.slice(r.b)}`;
  return s;
}

// A character that doesn't occur in normal text separates documents inside one secretlint call.
const SEP = '\n␞\n';
const BATCH_CHARS = 1_000_000;

/** Redact many texts: our patterns first, then secretlint over ~1 MB batches (one call per document would be ~10× slower). */
export async function redactTexts(texts: string[]): Promise<string[]> {
  const pre = texts.map(redactPatterns);
  const out: string[] = new Array(pre.length);
  let start = 0;
  while (start < pre.length) {
    let end = start;
    let size = 0;
    while (end < pre.length && (end === start || size + pre[end].length < BATCH_CHARS)) {
      size += pre[end].length + SEP.length;
      end++;
    }
    const parts = (await secretlintRedact(pre.slice(start, end).join(SEP))).split(SEP);
    if (parts.length === end - start) parts.forEach((p, i) => (out[start + i] = p));
    else for (let i = start; i < end; i++) out[i] = await secretlintRedact(pre[i]); // a match swallowed a separator
    start = end;
  }
  return out;
}

export async function redactDocs(docs: NewDoc[]): Promise<NewDoc[]> {
  const texts = await redactTexts(docs.map((d) => d.text));
  return docs.map((d, i) => ({ ...d, text: texts[i] }));
}
