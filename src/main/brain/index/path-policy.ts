import { win32 } from 'node:path';
import { REDACTION_MARK, redactTexts } from './redact';

// Credential files (and a few more): never indexed, even when tracked by git.
const SECRET_FILES = [
  /^\.env(\..*)?$/i,
  /\.(pem|key|p12|pfx|keystore|jks|tfvars)$/i,
  /\.tfstate(\..*)?$/i, // Terraform state holds resource secrets in plain text
  /^local\.settings\.json$/i, // Azure Functions local secrets
  /^id_(rsa|dsa|ecdsa|ed25519)/i,
  /^credentials.*\.json$/i,
  // Fail closed: any secrets.* file except JS/TS modules such as secrets.ts or secrets.test.ts (code that handles
  // secrets). secrets.py, secrets.php and the like are often config holding real keys, so they stay out.
  /^secrets\.(?!(?:.*\.)?(?:ts|tsx|js|jsx|mjs|cjs)$)/i,
  /^\.(npmrc|pypirc|netrc|git-credentials|pgpass|dockercfg|htpasswd|envrc)$/i,
  /\.env$/i,
  /^password(\.txt)?$/i,
  // With the folders named below, the entries that name credentials in the list of files Continue leaves out of its
  // index (Apache-2.0, core/indexing/ignore.ts). `*.env.*` is read in lower case and without blanks or code signs
  // before it, as a file name has it, so that a line of code is not taken for a file.
  /^[^\s()'"=]+\.env\.[a-z0-9_-]+$/,
  /^auth\.json$/i,
  /\.(p8|kdbx|ovpn)$/i,
  /^kubeconfig\.(ya?ml|conf)$|\.kubeconfig$/i,
  /^(service[-_]account.*|serviceAccountKey|client_secret.*|gcp-key)\.json$/i,
  /(^|-)firebase-adminsdk-.*\.json$/i,
  /^\.dev\.vars(\..+)?$/i, // Cloudflare Workers local secrets
  /^(\.vault-token|_netrc|\.my\.cnf|wp-config\.php)$/i,
  /^[^\s()'"=]+\.(truststore|ppk|gpg|secrets?|token)$/i,
];
// Folders that hold only credentials: nothing inside them is indexed.
const SECRET_DIRS = /(^|\/)\.(ssh|aws|gnupg|kube|docker|gcp|azure|gpg|secrets)\//i;

/** A schema says what such a file looks like and holds none of it. Inside a folder of credentials it is left out all the same. */
const SCHEMA = /\.schema\.json$/i;

// A file that holds no code and whose name begins or ends with one of these words holds what the word says; "secrets"
// counts only alone or with one other word, because longer names speak about secrets. Code that handles them (credentials.go, passwords.service.ts) stays, as does a manifest named secret.yaml.
const NO_CODE =
  /\.(txt|text|log|md|markdown|mdx|rst|adoc|asciidoc|org|csv|tsv|xlsx?|ods|docx?|odt|rtf|pdf|pages|numbers|json|ya?ml|toml|ini|cfg|conf|config|properties|xml|plist)$/i;
const WORD = '(?:passwords|passwd|credentials|logins|api[-_]?keys)';
const SECRETS = '^\\.?(?:(?:[^-_. ]+[-_. ])?secrets|secrets[-_. ][^-_. ]+)$';
const HOLDS = new RegExp(`^\\.?${WORD}(?=$|[-_. ])|(?<=[-_. ])${WORD}$|${SECRETS}`, 'i');

/**
 * Whether the name says so. `bare` is whether a word with no ending counts, which only a path known to be a file's may;
 * a name that begins with a dot (`.secrets`) is a file's wherever it stands.
 */
function holdsPasswords(name: string, bare: boolean): boolean {
  const ending = win32.extname(name);
  if (SCHEMA.test(name) || (ending === '' ? !bare && !name.startsWith('.') : !NO_CODE.test(name))) return false;
  return HOLDS.test(name.slice(0, name.length - ending.length));
}

// Alone the word is a command's or a sentence's; behind a folder it is the file.
const KUBECONFIG = /[\\/]kubeconfig$/i;

const credentialName = (rel: string): boolean =>
  SECRET_DIRS.test(rel.replace(/\\/g, '/')) ||
  KUBECONFIG.test(rel) ||
  (!SCHEMA.test(rel) && SECRET_FILES.some((re) => re.test(win32.basename(rel))));

export const isSecretFile = (rel: string): boolean =>
  credentialName(rel) || /^kubeconfig$/i.test(win32.basename(rel)) || holdsPasswords(win32.basename(rel), true);

/** How a program names its environment, which ends like an environment file and is none. */
const ENVIRONMENT = /(?:^|[^\w\-/\\:])(?:process|import\.meta|Deno|Bun|this|self)\.env(?:\.\w+)?$/;

/** A blank and then more than one word. */
const SENTENCE = /^\s+\S+\s+\S/;

/**
 * The same rule for a word out of a command, a printed line or an argument that may name a folder. A colon sets a
 * revision, a host or a line number beside a path, so each side of one is looked at as a name of its own. A word with no
 * ending is not taken for a file: `secrets` or `logins` is a word, a Kubernetes resource or a folder of code far more
 * often. Nor are several words behind a colon and a blank, which are the rest of a sentence (`docs: rework the
 * logins.md`).
 */
export function namesSecretFile(text: string): boolean {
  if (ENVIRONMENT.test(text)) return false;
  if (credentialName(text)) return true;
  return text
    .split(':')
    .filter((part) => !SENTENCE.test(part))
    .some((part) => credentialName(part.trim()) || holdsPasswords(win32.basename(part.trim()), false));
}

export type PathVerdict = 'ok' | 'secret-path' | 'secret-file' | 'excluded-by-you';

/**
 * The one rule for whether a project path may be stored, searched or sent: a path that holds a credential is left out whole, not
 * stored redacted; then the credential file names; then the user's exclusions. The working tree, commit file lists and session
 * file lists all pass through here, so the three cannot drift apart.
 */
export async function pathVerdicts(
  paths: readonly string[],
  excluded: (rel: string) => boolean,
): Promise<PathVerdict[]> {
  const safe = await redactTexts([...paths]);
  return paths.map((p, i) =>
    safe[i] !== p || REDACTION_MARK.test(p)
      ? 'secret-path'
      : isSecretFile(p)
        ? 'secret-file'
        : excluded(p)
          ? 'excluded-by-you'
          : 'ok',
  );
}
