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
  /^\.(npmrc|pypirc|netrc|git-credentials|pgpass|dockercfg)$/i,
];
// Folders that hold only credentials: nothing inside them is indexed.
const SECRET_DIRS = /(^|\/)\.(ssh|aws|gnupg|kube|docker)\//i;

export const isSecretFile = (rel: string): boolean =>
  SECRET_DIRS.test(rel.replace(/\\/g, '/')) || SECRET_FILES.some((re) => re.test(win32.basename(rel)));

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
