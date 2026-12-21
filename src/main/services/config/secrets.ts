import { app, safeStorage } from 'electron';
import { join } from 'path';
import { copyFile, readFile, rename, writeFile } from 'fs/promises';
import { CLOUD_PROVIDER_IDS, hostedSpec } from '../../../shared/providers';
import { STT_SPECS, sttEnvKeysOf } from '../../../shared/stt-providers';
import { PAGE_SECRET_IDS, SECRET_IDS } from '../../../shared/secret-ids';
import { UserFacingError } from '../../ipc/user-facing-error';
import { trackConfigWrite } from './config-writes';

// API keys, encrypted with the OS keychain (DPAPI on Windows, a keyring on Linux,
// Keychain on macOS) via safeStorage's async API; the sync API is removed in Electron 46.
// Keys are decrypted once at startup into memory owned by the main process, so getSecret
// stays synchronous. Without OS encryption, or on Linux when the backend is not a keyring,
// we refuse to store keys: no plaintext or base64 fallback.
// Falls back to process.env only in unpackaged builds. Raw keys
// never cross IPC — the renderer only ever sees boolean status.

// The speech provider's entry comes from its shared spec rather than from the registry: the registry imports the provider, which imports this file.
const ENV_FALLBACK: Record<string, string> = {
  ...Object.fromEntries(CLOUD_PROVIDER_IDS.map((id) => [id, hostedSpec(id).envKey])),
  ...Object.fromEntries(sttEnvKeysOf(STT_SPECS)),
};

// The OpenAI-compatible key has no env fallback on purpose: its URL is user-set,
// and a key from the environment cannot be tied to that URL.
const KEYED_IDS: readonly string[] = SECRET_IDS;

interface VaultFile {
  entries: Record<string, string>; // base64 of safeStorage ciphertext
}

const cache = new Map<string, string>();

function vaultPath(): string {
  return join(app.getPath('userData'), 'secrets.json');
}

function entriesOf(parsed: { entries?: unknown } | null): VaultFile {
  const entries = parsed?.entries;
  return {
    entries:
      entries && typeof entries === 'object' && !Array.isArray(entries) ? (entries as Record<string, string>) : {},
  };
}

// Lenient reader for startup: a hand-edited or damaged file must never stop the app from starting.
async function readVault(): Promise<VaultFile> {
  try {
    return entriesOf(JSON.parse(await readFile(vaultPath(), 'utf8')) as { entries?: unknown } | null);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.error('[secrets] unreadable vault, starting empty:', err);
    }
    return { entries: {} };
  }
}

// Strict reader for the write path: only a missing file means "no keys yet".
// Any other read error (EBUSY/EPERM from antivirus or sync tools) throws, so a
// save can never replace a vault it could not read. A file that is not valid
// JSON is copied to secrets.json.bak before it is replaced.
async function readVaultForWrite(): Promise<VaultFile> {
  let text: string;
  try {
    text = await readFile(vaultPath(), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { entries: {} };
    throw new UserFacingError(
      'The saved keys file could not be read, so the key was not saved. Close other programs using it and try again.',
      { cause: err },
    );
  }
  try {
    return entriesOf(JSON.parse(text) as { entries?: unknown } | null);
  } catch {
    await copyFile(vaultPath(), vaultPath() + '.bak');
    console.error('[secrets] keys file is not valid JSON; kept a copy as secrets.json.bak');
    return { entries: {} };
  }
}

/** Call once after app 'ready' and before anything reads a key. */
export async function initSecrets(): Promise<void> {
  cache.clear();
  const vault = await readVault();
  for (const [id, stored] of Object.entries(vault.entries ?? {})) {
    try {
      // shortcut: ignores shouldReEncrypt (key rotation); re-encrypt on read if a platform starts rotating keys.
      const { result } = await safeStorage.decryptStringAsync(Buffer.from(stored, 'base64'));
      cache.set(id, result);
    } catch (err) {
      console.error(`[secrets] failed to decrypt key for ${id}:`, err);
    }
  }
}

// Saves run one at a time: two overlapping read-modify-writes would each start
// from the same file, and the second write would drop the first one's key.
let pendingWrites: Promise<unknown> = Promise.resolve();

const KEY_STORAGE_UNAVAILABLE = 'Secure key storage is unavailable on this system, so the key was not saved.';

// basic_text encrypts with a hard-coded password, and unknown means no backend has been chosen.
const LINUX_KEYRING_BACKENDS: ReadonlySet<string> = new Set(['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']);

// getSelectedStorageBackend is Linux-only. A test double that omits it predates this check; Electron always provides it.
function assertLinuxKeyring(): void {
  if (process.platform !== 'linux') return;
  if (typeof safeStorage.getSelectedStorageBackend !== 'function') return;
  let backend: unknown;
  try {
    backend = safeStorage.getSelectedStorageBackend();
  } catch {
    // The thrown text can echo a key a caller put there. Log a fixed line and drop the cause.
    console.error('[secrets] the secure storage backend could not be read, so the key was not saved');
    throw new UserFacingError(KEY_STORAGE_UNAVAILABLE);
  }
  if (typeof backend !== 'string' || !LINUX_KEYRING_BACKENDS.has(backend)) {
    console.error('[secrets] the secure storage backend is not a keyring, so the key was not saved');
    throw new UserFacingError(KEY_STORAGE_UNAVAILABLE);
  }
}

export function setSecret(id: string, value: string): Promise<void> {
  const run = trackConfigWrite(pendingWrites.then(() => saveSecret(id, value)));
  pendingWrites = run.catch(() => {});
  return run;
}

async function saveSecret(id: string, value: string): Promise<void> {
  const vault = await readVaultForWrite();
  if (!value) {
    delete vault.entries[id];
  } else {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) {
      throw new UserFacingError(KEY_STORAGE_UNAVAILABLE);
    }
    assertLinuxKeyring();
    vault.entries[id] = (await safeStorage.encryptStringAsync(value)).toString('base64');
  }
  const tmp = vaultPath() + '.tmp';
  await writeFile(tmp, JSON.stringify(vault, null, 2), { mode: 0o600 });
  await rename(tmp, vaultPath());
  // Only now is the change on disk; a failed write must not look like a saved key.
  if (value) cache.set(id, value);
  else cache.delete(id);
}

export interface SecretRuntime {
  isPackaged: boolean;
  env: NodeJS.ProcessEnv;
}

function runtime(): SecretRuntime {
  return { isPackaged: app.isPackaged, env: process.env };
}

export function getSecret(id: string, rt: SecretRuntime = runtime()): string | null {
  const stored = cache.get(id);
  if (stored) return stored;
  if (rt.isPackaged) return null; // a packaged app never reads keys from the environment
  const envName = (ENV_FALLBACK as Record<string, string | undefined>)[id];
  return (envName && rt.env[envName]) || null;
}

/** Which providers have a usable key (stored or, in dev, env). Safe to send to a renderer. Only the slots this build offers are listed: none in the Store build. */
export function secretsStatus(rt: SecretRuntime = runtime()): Record<string, boolean> {
  const status: Record<string, boolean> = {};
  for (const id of PAGE_SECRET_IDS) {
    status[id] = getSecret(id, rt) !== null;
  }
  return status;
}

/** Development convenience: read `.env` from the working directory. Never in a packaged build. */
export function loadDevEnvFile(isPackaged: boolean, load: () => void = () => process.loadEnvFile()): boolean {
  if (isPackaged) return false;
  try {
    load();
    return true;
  } catch {
    return false; // no .env file: normal
  }
}

/** Replace every key getSecret can return (stored, or env fallback when active) found in `text`. Used on anything that is about to leave main as a message. */
export function redactStoredSecrets(text: string, rt: SecretRuntime = runtime()): string {
  const values = new Set<string>(cache.values());
  for (const id of KEYED_IDS) {
    const v = getSecret(id, rt);
    if (v) values.add(v);
  }
  // A stored value may wrap a token with its origin ({ origin, token }: the account session). Redact the token itself too.
  for (const v of [...values]) {
    try {
      const inner = (JSON.parse(v) as { token?: unknown } | null)?.token;
      if (typeof inner === 'string' && inner.length >= 8) values.add(inner);
    } catch {
      // not JSON: a plain key, already in the set
    }
  }
  let out = text;
  for (const value of values) {
    if (value) out = out.split(value).join('[redacted]');
  }
  return out;
}
