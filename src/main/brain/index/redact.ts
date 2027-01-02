import type { lintSource } from '@secretlint/core';
import type { NewDoc } from '../types';

// secretlint is loaded when a text is first scanned (indexing or a preparation run), not when this module is imported, so the app does
// not pay for it at startup. `preloadRedaction` lets the app load it after the main window has shown.
// The rules built into secretlint that it recommends, without its comment filter: a "secretlint-disable" comment in one document would
// otherwise switch scanning off for every document after it in the same batch.
interface Secretlint {
  lintSource: typeof lintSource;
  config: { rules: { id: string; rule: unknown }[] };
}
let secretlint: Promise<Secretlint> | undefined;
function loadSecretlint(): Promise<Secretlint> {
  secretlint ??= (async () => {
    const [{ lintSource }, { recommendedRules }] = await Promise.all([
      import('@secretlint/core'),
      import('@secretlint/core/builtin'),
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
  /** Sticky and bounded: the part of the value that is tested. Without it the label ends in a quote and the value runs to its like. */
  value?: RegExp;
  /** Sticky: how far the redaction of an accepted value runs. */
  rest?: RegExp;
  /** The value is a block of YAML: it runs on through the lines indented as its first one is. */
  block?: boolean;
  test: (value: string, label: string) => boolean;
  /** For texts that are a file of settings, or for all others; both when absent. */
  in?: 'settings' | 'other';
}

/**
 * The files of settings, where a value without quotes is the value itself; in code, a session or a commit message it
 * may as well be a name (`token: accessToken`). The one list: who redacts a file's text asks here.
 */
const SETTINGS_FILE =
  /(?:\.(?:ya?ml|properties|ini|conf|cnf|cfg|env|toml)(?:\.(?:tmpl|tpl|template|example|sample|dist|j2))?|(?:^|\/)env\.(?:example|sample|template|dist))$/i;
// What a folder of translations holds are sentences for people, whatever their names.
const TRANSLATIONS = /(?:^|\/)(?:locales?|i18n|l10n|lang|translations)\//i;
export const isSettingsFile = (rel: string): boolean => SETTINGS_FILE.test(rel) && !TRANSLATIONS.test(rel);

// In a file of settings. A value that begins like this has nothing of its own: a reference, a template, a
// placeholder, a tag, an alias, a path, or what an earlier rule has marked. It is taken all the same when it holds a
// default, of a shell or Compose, of Spring, or one in quotes.
const POINTS = /^(?:\$|\{\{|<|%|!|\*|\/|\.{1,2}[\\/]|~[\\/]|[A-Za-z]:[\\/]|\[REDACTED:)/;
const DEFAULTS = [
  /:[-=](?=[^}$"'])/,
  /^\$\{\w+-(?=[^}$])/,
  /^\$\{(?!(?:env|file|vault|ssm|secretsmanager):)[\w.]+:(?![-=?}$])/,
  /(?::[-=]|default )["']/,
];

/** What is written for no value, or for one that is given elsewhere. */
const NO_VALUE = /^(?:null|none|true|false|string|enabled|prompt|empty)$/i;
/** A place where a secret is kept, not the secret. */
const PLACE = /^(?:(?:\.{0,2}|~)\/[\w.-]+\/|[A-Za-z]:\\|(?:op|vault|file|https?):\/\/|arn:aws|projects\/[\w-]+\/)/;

/** `label` ends with the sign, `value` begins behind it. */
function isSetting(value: string, label: string, least = 8): boolean {
  // The name stands inside `${NAME:?...}` or `${NAME:-$OTHER}`.
  if (label.endsWith(':') && /^(?:\?|[-=][$}])/.test(value)) return false;
  // A `#` behind a blank begins a comment; what is hidden stays the whole.
  const v = (label.slice(-1) + value)
    .split(/[ \t]#/, 1)[0]
    .slice(1)
    .trimEnd();
  return v.length >= least && (!POINTS.test(v) || DEFAULTS.some((form) => form.test(v)));
}

/** The redaction marker, `[REDACTED:<rule id>]`. Rule ids may hold digits (secretlint has `1password`). The one definition: other code that must recognise a marker imports it. A path that already holds a marker is treated as a credential path by `pathVerdicts`. */
export const REDACTION_MARK = /\[REDACTED:[a-z0-9-]+\]/;
const WHOLE_MARK = new RegExp(`^${REDACTION_MARK.source}$`);

/** Whether letters look drawn at random: both cases, and on average few letters before the next word would begin. */
function looksDrawn(value: string): boolean {
  if (!/[a-z]/.test(value) || !/[A-Z]/.test(value)) return false;
  const words = value.split(/[._~+/=-]+|(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/).filter(Boolean);
  return words.join('').length / words.length < 3.5;
}

// Patterns secretlint's recommended rules miss or that we want to catch by shape.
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
  // Google API keys: neither our labels nor secretlint's rules catch one written without a label.
  { name: 'api-key', re: /\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/g },
  // "hf_" and a long run without a further underscore, which the names of functions and variables have.
  { name: 'huggingface-token', re: /(?<![A-Za-z0-9])hf_[A-Za-z0-9]{30,}/g },
  { name: 'slack-token', re: /xapp-\d-[A-Za-z0-9-]{20,}/g },
  { name: 'webhook-secret', re: /whsec_[A-Za-z0-9+/=]{24,}/g },
  { name: 'discord-webhook', re: /discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[A-Za-z0-9_-]+/g },
  { name: 'client-secret', re: /GOCSPX-[A-Za-z0-9_-]{20,}/g },
  // The key in a Sentry DSN, alone or with its older secret half, in front of the host and the project's number.
  {
    name: 'sentry-dsn',
    re: /(:\/\/)[0-9a-f]{32}(?::[0-9a-f]{32})?(?=@[\w.-]+(?::\d+)?(?:\/[\w-]+){0,4}\/\d+)/g,
    keepLabel: true,
  },
  { name: 'github-token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/g },
  // Starts only where a run of token characters starts: "eyJ-eyJ-..." would otherwise backtrack quadratically.
  { name: 'jwt', re: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  {
    name: 'auth-header',
    re: /(\b(?:Bearer|Token|Basic)\s+)(?=[A-Za-z0-9._~+/=-]*\d)[A-Za-z0-9._~+/=-]{16,}/g,
    keepLabel: true,
  },
  // A Bearer token without a digit: long, in both cases, and not words written together, as a name in code is.
  {
    name: 'auth-header',
    re: /(\bBearer\s+)[A-Za-z._~+/=-]{24,}(?![A-Za-z0-9._~+/=-])/g,
    keepLabel: true,
    test: (m) => looksDrawn(m.replace(/^Bearer\s+/, '')),
  },
  // Anchored on "://" (any scheme, however long). The password runs to the last '@' before the host, so a raw
  // '@' inside it is covered too.
  { name: 'url-credentials', re: /(:\/\/[^/\s:@]*:)[^\s/]+(?=@)/g, keepLabel: true },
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

/** curl's options that take `name:password`: a server's or a proxy's, short ones also behind other flags. */
const CURL_USER = String.raw`-[A-Za-z]{0,8}[uU]|--(?:proxy-)?user`;
/** A user's name: written out, or a variable. */
const CURL_NAME = String.raw`(?:\$\{?\w{1,64}\}?|[^\s"':$<{]{1,128})`;
/** Not a password: a variable, a template or a placeholder stands for none. */
const isCurlPassword = (v: string): boolean =>
  !/^(?:[$<{%*[]|(?:password|passwd|pass|pwd|secret|token|changeme|x+)[.,;)`]*$)/i.test(v);

/**
 * curl's password in quotes, blanks and all: the quotes around the name and the password, or around the password alone,
 * on a command line and in a list of words (`["curl", "-u", "name:password"]`).
 */
const CURL_QUOTED: LabelRule[] = [`"`, `'`].flatMap((q) => {
  const value = new RegExp(String.raw`(?:\\.|[^${q}\\\r\n]){1,512}(?=${q})`, 'y');
  const line = String.raw`\bcurl\b(?:[^\r\n]|\\\r?\n){0,300}?(?<=\s)(?:${CURL_USER})(?:[ \t]*|=)(?:${q}${CURL_NAME}:|${CURL_NAME}:${q})`;
  const words = String.raw`\bcurl["'][^\]]{0,300}?(?<=["'])(?:(?:${CURL_USER})${q}\s{0,40},\s{0,40}${q}|-[A-Za-z]{0,8}[uU]|--(?:proxy-)?user=)${CURL_NAME}:`;
  return [line, words].map((source) => ({
    name: 'cli-credential',
    label: new RegExp(source, 'g'),
    value,
    test: isCurlPassword,
  }));
});

const LABELLED: LabelRule[] = [
  {
    // In a file of settings, the value after a name that ends in a password word, whatever it looks like.
    name: 'assignment',
    label: /(?:passw(?:or)?d|pwd|passphrase)["']?[ \t]*[:=][ \t]*/gi,
    // Up to the first quote, and past it where a default is itself quoted.
    value: /[^"'\r\n]{0,160}(?:(?<=:[-=]|default )(["'])(?!\1)[^\r\n]{0,160})?/y,
    rest: /[^"'\r\n]*/y,
    test: isSetting,
    in: 'settings',
  },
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
  ...CURL_QUOTED,
  {
    // curl -u name:password without quotes around the password. The name stays.
    name: 'cli-credential',
    label: new RegExp(
      String.raw`\bcurl\b(?:[^\r\n]|\\\r?\n){0,300}?(?<=\s)(?:(?:${CURL_USER})(?:[ \t]*|=))["']?${CURL_NAME}:`,
      'g',
    ),
    value: /[^\s"']{1,512}/y,
    rest: /[^\s"']*/y,
    test: isCurlPassword,
  },
  {
    // Any label containing "key" whose value looks random: 32+ characters mixing upper case, lower case and digits.
    // IDs such as GUIDs (no upper case) and long names stay searchable.
    name: 'key-assignment',
    // "-data" is how a kubeconfig names a key it holds itself: client-key-data.
    label: /[Kk][Ee][Yy](?:-[Dd][Aa][Tt][Aa])?[A-Za-z0-9_]{0,32}["']?\s*[:=]\s*["']?/g,
    value: /[A-Za-z0-9+/=_-]{32,512}/y,
    rest: /[A-Za-z0-9+/=_-]*/y,
    test: (v) => /[A-Z]/.test(v) && /[a-z]/.test(v) && /\d/.test(v),
  },
  {
    // Everywhere else only a value that no expression can be: words joined by dashes, standing alone.
    name: 'assignment',
    label: /(?:passw(?:or)?d|pwd|passphrase)["']?[ \t]*[:=][ \t]*/gi,
    value: /(?=[A-Za-z-]{8})[A-Za-z]{1,512}(?:-[A-Za-z]{1,512}){1,64}(?!\S)/y,
    rest: /[A-Za-z-]*/y,
    test: () => true,
    in: 'other',
  },
];

/** How the name of a credential ends. The name of a Kubernetes secret ("imagePullSecret", "tls-secret") is none. */
const CREDENTIAL = String.raw`(?:passw(?:or)?d|pwd|passphrase|(?<!by|com|tres|sur)pass|(?<!(?:pull|tls|existing|cert)[_-]?)secret|(?:api|access|private|secret|signing|encryption|session|master|auth)[_-]?key|token|credentials?)`;
/** The same in upper case, without the words for a password. */
const UPPER =
  '(?:(?<!(?:PULL|TLS|EXISTING|CERT)_?)SECRET|TOKEN|(?:API|ACCESS|PRIVATE|SECRET|SIGNING|ENCRYPTION|SESSION|MASTER|AUTH)_?KEY|CREDENTIALS?)';
/** A label put together: "§" is a credential's name, "~" a run of blanks (bounded, so that a long one is not walked again and again), "Q" a quote. */
const label = (source: string, flags = 'gi'): RegExp =>
  new RegExp(
    source
      .replaceAll('§', CREDENTIAL)
      .replaceAll('~', String.raw`\s{0,80}`)
      .replaceAll('Q', '["\'`]'),
    flags,
  );

/** A quoted value that has nothing of its own: a reference, a template or a placeholder. */
const REFERS = /^(?:\$\{(?:env:)?[\w.]+\}|\$\([^)]*\)|\$[A-Z_][A-Z0-9_]*|\{\{.*\}\}|<[\w -]+>|%\w*\([^)]*\)[%s]?)$/;
/** What a list of rules or casts says about a password field. */
const FIELD_RULE =
  /^(?:(?:required|nullable|sometimes|confirmed|string|hashed|encrypted|bail|min|max)(?::[\w,.]+)?(?:\||$))+$/;
const isWritten = (v: string): boolean => !REFERS.test(v) && !FIELD_RULE.test(v) && !NO_VALUE.test(v) && !PLACE.test(v);
/** One unbroken word: a value with blanks behind the name of a token or a key is a sentence about it. */
const isWord = (v: string): boolean => isWritten(v) && !/\s/.test(v);

/** A setting's value from four characters on. */
const isShortSetting = (v: string, label: string): boolean =>
  isSetting(v, label, 4) && !NO_VALUE.test(v.split(/[ \t]#/, 1)[0].trimEnd());

const quotedAfter = (source: string, test = isWritten): LabelRule => ({
  name: 'assignment',
  label: label(source),
  test,
});

/** A quoted value and the ways languages bind one to a name, besides `name: "value"` and `name = "value"`. */
const BOUND: LabelRule[] = [
  // The plain signs once more: a value that holds the other quote sign is taken whole.
  quotedAfter(String.raw`§Q?~[:=]~Q`),
  // Go's `:=`; `=>` behind a quoted name or a Ruby symbol (behind a bare one it begins a function).
  quotedAfter(String.raw`§~:=~Q`),
  quotedAfter(String.raw`(?:§Q|:\w{0,64}?§)~=>~Q`),
  quotedAfter(String.raw`§Q~\]~=~Q`),
  // A declared type between the name and the sign.
  quotedAfter(String.raw`§[?!]?~:~[&?*\w.<>[\]']{1,40}(?:(?:[ \t]{1,8}\|?[ \t]{0,8}|\|)[&?*\w.<>[\]']{1,40}){0,3}~=~Q`),
  // Without a colon the type is one word and the sign stands free: anything looser is SQL (`token WHERE state = 'x'`) or markup.
  quotedAfter(String.raw`§[ \t]{1,8}[&?*\w.<>[\]]{1,40}[ \t]{1,8}=~Q`),
  quotedAfter(String.raw`§~\[\w{0,10}\]~=~Q`),
  // What is used when the setting is missing.
  quotedAfter(String.raw`§(?:Q~[\])]|\)|\])?~(?:\?\?=?|\|\|=?)~Q`),
  quotedAfter(String.raw`§Q~[\])]~(?:\?:|or\b|\{)~Q`),
  quotedAfter(String.raw`§Q~\)~\.unwrap_or(?:_else)?\(~(?:\|\w{0,20}\|~)?(?:String::from\(~)?Q`),
  quotedAfter(String.raw`\$\{\w{0,64}?§:?[-=]Q`),
  quotedAfter(String.raw`variable~Q[\w-]{0,64}?§Q~\{[^{}]{0,400}?\bdefault~=~Q`),
  // Flags and options of a command line. The forms whose names end in P take a one-letter name first.
  quotedAfter(String.raw`\.String(?:Var)?\(~(?:&?[\w.]{1,80}~,~)?Q[\w.-]{0,64}?§Q~,~Q`),
  quotedAfter(String.raw`\.String(?:Var)?P\(~(?:&?[\w.]{1,80}~,~)?Q[\w.-]{0,64}?§Q~,~Q\w?Q~,~Q`),
  quotedAfter(String.raw`Q--[\w-]{0,64}?§Q(?:[^()]|\([^()\r\n]{0,200}\)){0,300}?\bdefault~=~Q`),
  quotedAfter(String.raw`Q--[\w-]{0,64}?§[ =][^"'\r\n]{0,40}Q~,~Q[^"'\r\n]{0,200}Q~,~Q`),
  quotedAfter(String.raw`Q--[\w-]{0,64}?§Q~,~Q`, (v) => !v.startsWith('-') && isWord(v)),
  quotedAfter(String.raw`(?<![a-z])(?:set|with)_?\w{0,30}?§\(~Q`),
  // A name and its value side by side: a container's environment, a .NET setting.
  quotedAfter(
    String.raw`\b(?:name|key)Q?~[:=]~Q[\w.:-]{0,64}?§Q~,?(?:~Q\w{1,20}Q~:~(?:Q[^"'\r\n]{0,80}Q|\w{1,40})~,){0,2}~Q?valueQ?~[:=]~Q`,
  ),
  // The second value of a call is its default. After the options: `add("api_key", "--password", "value")` names one there.
  quotedAfter(
    String.raw`(?:env[\w.]{0,30}|environ\.get|ENV\.fetch|setdefault|[gs]etProperty|getOrDefault|GetValue(?:<\w{1,40}\??>)?|\b(?:get|config|define))\(~Q[\w.:-]{0,64}?§Q~,~(?:default~=~)?Q`,
  ),
  // The same where the rule for upper-case names above has already taken the start: `DB_PASSWORD = os.environ.get(` up to the quote.
  quotedAfter(String.raw`\[REDACTED:assignment\]~Q[\w.:-]{0,64}?§Q~,~(?:default~=~)?Q`),
  quotedAfter(String.raw`§[ \t]{0,8}=[ \t]{0,8}\[REDACTED:assignment\]~(?:\?\?=?|\|\|=?|\?:|or\b)~Q`),
];

const XML_VALUE = { value: /[^<>{}\r\n]{4,4096}(?=\]\]>|\s{0,80}<\/)/y, rest: /(?:)/y, test: isWritten };
/** Values that end at a sign of their own. */
const ENDED: LabelRule[] = [
  {
    name: 'assignment',
    label: label(String.raw`<[\w.:-]{0,64}?§(?:[ \t][^<>]{0,100})?>~(?:<!\[CDATA\[)?`),
    ...XML_VALUE,
  },
  {
    name: 'assignment',
    label: label(
      String.raw`<property~[^<>]{0,100}?name~=~Q[\w.:-]{0,64}?§Q[^<>]{0,100}>~|<name>~[\w.:-]{0,64}?§~</name>~<value>~`,
    ),
    ...XML_VALUE,
  },
  {
    // The default of a shell variable.
    name: 'assignment',
    label: label(String.raw`\$\{\w{0,64}?§:?[-=]`),
    value: /(?!\$)[^}"'\r\n]{4,512}/y,
    rest: /[^}"'\r\n]*/y,
    test: isWritten,
  },
];

/** The value of a setting as far as it can go: to a quote, though not to an apostrophe inside a word. */
const TO_QUOTE = /[^"'\r\n]*(?:(?<=\w)'(?=\w)[^"'\r\n]*)*/y;

/** Files of settings, where a value without quotes is taken to the end of its line. */
const SETTINGS: LabelRule[] = (
  [
    {
      // A block of YAML: the text stands on the lines below.
      name: 'assignment',
      label: label(
        String.raw`(?:passw(?:or)?d|pwd|passphrase|(?<!by|com|tres|sur)pass|(?-i:${UPPER}))["']?[ \t]*:[ \t]*[|>][-+\d]{0,2}[ \t]*(?:#[^\r\n]{0,200})?\r?\n[ \t]+`,
      ),
      value: /[^\r\n]{4,512}/y,
      block: true,
      test: (v) => isShortSetting(v, ' '),
    },
    {
      // A name and its value in YAML, where the quotes may be missing.
      name: 'assignment',
      label: label(
        String.raw`\b(?:name|key):[ \t]*["']?[\w.-]{0,64}?§["']?(?:,|[ \t]*\r?\n(?:[ \t]*(?:#[^\r\n]{0,200})?\r?\n){0,3})[ \t]*value:[ \t]*["']?`,
      ),
      value: /[^"'\r\n]{4,512}/y,
      rest: TO_QUOTE,
      test: (v) => isShortSetting(v, ' ') && !PLACE.test(v),
    },
    {
      // The value after a name that ends in a password word, whatever it looks like. `pass` counts where a setting's name can end so:
      // `echo "PASS: ..."` is a message and `proxy_pass` an address.
      name: 'assignment',
      label: label(
        String.raw`(?:passw(?:or)?d|pwd|passphrase|(?<=[._-]|^[ \t]{0,80}(?:-[ \t]{1,8})?["']?|[{,][ \t]{0,8}["']?)(?<!(?:proxy|fastcgi|uwsgi|scgi|grpc|memcached|(?<![a-z])(?:on|first|last))_)pass|(?-i:(?<=[a-z])Pass))["']?[ \t]*[:=][ \t]*`,
        'gim',
      ),
      // Up to the first quote, and past it where a default is itself quoted.
      value: /(?:[^"'\r\n]|(?<=\w)'(?=\w)){0,160}(?:(?<=:[-=]|default )(["'])(?!\1)[^\r\n]{0,160})?/y,
      rest: TO_QUOTE,
      test: isShortSetting,
    },
    {
      // Between braces, where the value ends at the comma: the credentials of the rule below.
      name: 'assignment',
      label: new RegExp(String.raw`(?<=[{,][ \t]{0,8}["']?)[A-Z0-9_]{0,64}${UPPER}["']?[ \t]*:[ \t]+`, 'g'),
      value: /[^\s,{}"']{4,512}(?=[ \t]*[,}])/y,
      test: (v, name) => isShortSetting(v, name) && isWord(v) && !(/TOKEN/.test(name) && /^\d+$/.test(v)),
    },
    {
      // The other credentials only under an upper-case name, one of an environment: in lower case the value may name a Kubernetes secret.
      name: 'assignment',
      label: new RegExp(
        String.raw`(?<=^[ \t]{0,80}(?:-[ \t]{1,8})?["']?|[{,][ \t]{0,8}["']?)[A-Z0-9_]{0,64}${UPPER}["']?(?:[ \t]*:[ \t]+|=)`,
        'gm',
      ),
      value: /(?:[^"'\r\n]|(?<=\w)'(?=\w)){4,512}/y,
      rest: TO_QUOTE,
      test: (v, name) => {
        const word = v.split(/[ \t]#/, 1)[0].replace(/[ \t}\]]+$/, '');
        return isShortSetting(v, name) && isWord(word) && !(/TOKEN/.test(name) && /^\d+$/.test(word));
      },
    },
  ] satisfies LabelRule[]
).map((rule) => ({ ...rule, in: 'settings' }));

/** Lines of a Dockerfile and of a Makefile. */
const BUILD_FILES: LabelRule[] = [
  {
    name: 'assignment',
    label: label(String.raw`(?<!\w)\w{0,64}?§=(?<=^[ \t]{0,80}(?:ENV|ARG)[ \t][^\r\n]{0,300})`, 'gim'),
    value: /(?!\$)[^\s"']{4,512}/y,
    rest: /[^\s"']*/y,
    test: isWritten,
  },
  {
    name: 'assignment',
    label: label(String.raw`^[ \t]*ENV[ \t]+\w{0,64}?§[ \t]+["']?`, 'gim'),
    value: /(?!\$)[^\s"']{4,512}(?=["']?[ \t]*\r?$)/my,
    rest: /[^\s"']*/y,
    test: isWritten,
  },
  {
    // `:=` behind a name in lower case is Go's, and what follows it an expression.
    name: 'assignment',
    label: label(
      String.raw`^[ \t]*(?:(?:override|export)[ \t]+)?(?:\w{0,64}?§[ \t]*\?=|(?-i:[A-Z0-9_]{0,64}(?:PASSWORD|PASSWD|PASS|PWD|${UPPER}))[ \t]*[:+]=)[ \t]*`,
      'gim',
    ),
    value: /[^\s"'$()][^"'\r\n()]{3,512}(?!\()/y,
    rest: /[^"'\r\n]*/y,
    test: isWritten,
  },
];

/**
 * Read after the rules above and on their result, so that they only take more away and what those hide stays hidden. In this order:
 * the rules that know where a value ends come first, so that one that takes the rest of a line hides no name another needs.
 */
const FURTHER: LabelRule[] = [...BOUND, ...ENDED, ...SETTINGS, ...BUILD_FILES];

const newlines = (s: string): string => '\n'.repeat(s.split('\n').length - 1);

/** What stands between a quote and the next one like it that is not escaped, four characters or more. */
const CLOSED_BY: Record<string, RegExp> = {
  '"': /(?=(?:[^"\\\r\n]|\\.){4})[^"\\\r\n]*(?:\\.[^"\\\r\n]*)*/y,
  "'": /(?=(?:[^'\\\r\n]|\\.){4})[^'\\\r\n]*(?:\\.[^'\\\r\n]*)*/y,
  '`': /(?=(?:[^`\\\r\n]|\\.){4})[^`\\\r\n]*(?:\\.[^`\\\r\n]*)*/y,
};

/** Where the block of YAML ends whose first line's text begins at `start`: behind the last line that is indented as far. */
function blockEnd(text: string, start: number): number {
  const indent = start - (text.lastIndexOf('\n', start - 1) + 1);
  const lineEnd = (from: number): number => {
    const at = text.indexOf('\n', from);
    return at < 0 ? text.length : at;
  };
  let end = lineEnd(start);
  for (let at = end + 1; at < text.length; at = lineEnd(at) + 1) {
    const line = text.slice(at, lineEnd(at));
    if (line.trim() === '') continue;
    if (line.length - line.trimStart().length < indent) break;
    end = at + line.length;
  }
  return text[end - 1] === '\r' ? end - 1 : end;
}

function redactLabelled(text: string, r: LabelRule): string {
  let out = '';
  let last = 0;
  r.label.lastIndex = 0;
  for (let m = r.label.exec(text); m; m = r.label.exec(text)) {
    const start = m.index + m[0].length;
    const value = r.value ?? CLOSED_BY[text[start - 1]];
    value.lastIndex = start;
    const v = value.exec(text)?.[0];
    // Nothing consumed on a miss: a later label inside this value is still tried. A value that is exactly one
    // marker was redacted by an earlier rule; anything after a marker is still checked.
    if (!v || WHOLE_MARK.test(v) || !r.test(v, m[0])) continue;
    const rest = r.rest ?? value;
    rest.lastIndex = start;
    rest.exec(text);
    const end = r.block ? blockEnd(text, start) : Math.max(start + v.length, rest.lastIndex);
    out += `${text.slice(last, start)}[REDACTED:${r.name}]${newlines(text.slice(start, end))}`;
    last = end;
    r.label.lastIndex = last;
  }
  return out + text.slice(last);
}

/**
 * Our own patterns. A redacted span keeps its line breaks, so line numbers in a file stay right. `settings` says that the
 * text is that of a file of settings (`isSettingsFile`).
 */
export function redactPatterns(text: string, settings = false): string {
  let s = text;
  for (const { name, re, keepLabel, test } of PATTERNS) {
    s = s.replace(re, (...m: unknown[]) => {
      const all = String(m[0]);
      if (test && !test(all)) return all;
      const label = keepLabel ? String(m[1]) : '';
      return `${label}[REDACTED:${name}]${newlines(all.slice(label.length))}`;
    });
  }
  const kind = settings ? 'settings' : 'other';
  for (const r of [...LABELLED, ...FURTHER]) if (!r.in || r.in === kind) s = redactLabelled(s, r);
  return s;
}

/** The number a tool prints before each line of one file: "     1\t", "1→", and a search's "12:" or "12-". */
const LINE_NUMBER = /^[ \t]*\d+(?:\t|→|:|-)/;
// Every name of a file of settings holds one of these: text without any is not searched for heads.
const SETTINGS_HINT = /\.(?:ya?ml|properties|ini|conf|cnf|cfg|env|toml)|env\.(?:example|sample|template|dist)/i;

/** The "path:12:", "path-12-" or "path:" a search prints before a line of a file of settings, if the line has one. */
function settingsHead(line: string): string | undefined {
  const start = line.slice(0, 300);
  if (!SETTINGS_HINT.test(start)) return undefined;
  // Every place a path could end: the first one with the name of a file of settings before it.
  for (const m of start.matchAll(/:|-(?=\d)/g)) {
    const path = start.slice(0, m.index).replace(/\\/g, '/');
    const end = isSettingsFile(path) ? /^(?:[:-]\d+[:-]|:)/.exec(start.slice(m.index))?.[0] : undefined;
    // Without a line number, a blank in the name says that this is a sentence or code (`if settings.ENV: ...`), not a path.
    if (end && (end !== ':' || !/\s[^/]*$/.test(path))) return start.slice(0, m.index + end.length);
  }
  return undefined;
}

/** Redacts as settings what follows the head of each line that has one, read as one text; the heads are put back. */
function redactAfter(text: string, headOf: (line: string) => string | undefined): string {
  const lines = text.split('\n');
  const heads = lines.map(headOf);
  const rests = lines.flatMap((line, i) => (heads[i] === undefined ? [] : [line.slice(heads[i].length)]));
  // A redacted span keeps its line breaks, so each line keeps its place.
  const done = redactPatterns(rests.join('\n'), true).split('\n');
  let next = 0;
  return lines.map((line, i) => (heads[i] === undefined ? line : heads[i] + done[next++])).join('\n');
}

/**
 * `redactPatterns` for what a tool shows: all of a file of settings when `settings` says so, and in every text the lines
 * a search names such a file before. The second pass runs on the first one's result, so it only takes more away.
 */
export function redactShown(text: string, settings: boolean): string {
  const first = settings ? redactAfter(text, (line) => LINE_NUMBER.exec(line)?.[0] ?? '') : redactPatterns(text);
  return SETTINGS_HINT.test(first) ? redactAfter(first, settingsHead) : first;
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

/**
 * Redact many texts: our patterns first, then secretlint over ~1 MB batches (one call per document would be ~10× slower).
 * `settings` is for texts that are those of a file of settings.
 */
export async function redactTexts(texts: string[], settings = false): Promise<string[]> {
  const pre = texts.map((t) => redactPatterns(t, settings));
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
