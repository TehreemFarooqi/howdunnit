import { tempDir } from '../../../helpers/temp';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { readFile as ReadFile } from 'fs/promises';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const h = vi.hoisted(() => ({ dir: '', failRead: null as null | string }));

vi.mock('fs/promises', async (orig) => {
  const real = await orig<{ readFile: typeof ReadFile }>();
  return {
    ...real,
    readFile: ((...a: Parameters<typeof real.readFile>) => {
      if (h.failRead) return Promise.reject(Object.assign(new Error('locked'), { code: h.failRead }));
      return real.readFile(...a);
    }) as typeof real.readFile,
  };
});

vi.mock('electron', () => ({
  app: { getPath: () => h.dir },
  safeStorage: {
    isAsyncEncryptionAvailable: vi.fn(async () => true),
    encryptStringAsync: vi.fn(async (s: string) => Buffer.from('enc:' + s)),
    decryptStringAsync: vi.fn(async (b: Buffer) => ({
      result: b.toString().slice(4),
      shouldReEncrypt: false,
    })),
    encryptString: vi.fn(() => {
      throw new Error('sync safeStorage must not be used');
    }),
    decryptString: vi.fn(() => {
      throw new Error('sync safeStorage must not be used');
    }),
  },
}));

import { safeStorage } from 'electron';
import {
  initSecrets,
  getSecret,
  setSecret,
  secretsStatus,
  loadDevEnvFile,
  redactStoredSecrets,
} from '../../../../src/main/services/config/secrets';

// Built from pieces so no source line holds a key-shaped literal (secret scanners flag those).
const ENV_KEY = ['sk', 'env', 'ONLY', '123'].join('-');

beforeEach(async () => {
  h.failRead = null;
  if (h.dir) rmSync(h.dir, { recursive: true, force: true });
  h.dir = tempDir('howdunnit-secrets-');
  // A key exported in the developer's shell would mask what the vault returns.
  for (const name of [
    'ANTHROPIC_API_KEY',
    'OPENAI_API_KEY',
    'GEMINI_API_KEY',
    'DEEPGRAM_API_KEY',
    'OPENAI_COMPATIBLE_API_KEY',
  ]) {
    delete process.env[name];
  }
  await initSecrets();
});

describe('secrets vault (async safeStorage)', () => {
  it('encrypts on write, never stores plaintext, and survives a restart', async () => {
    await setSecret('anthropic', 'sk-ant-SECRET');
    expect(getSecret('anthropic')).toBe('sk-ant-SECRET');
    const onDisk = readFileSync(join(h.dir, 'secrets.json'), 'utf8');
    expect(onDisk).not.toContain('sk-ant-SECRET');

    await initSecrets(); // simulated restart: reload from disk
    expect(getSecret('anthropic')).toBe('sk-ant-SECRET');
  });

  it('deletes a key when set to empty', async () => {
    await setSecret('deepgram', 'dg-1');
    await setSecret('deepgram', '');
    await initSecrets();
    expect(getSecret('deepgram')).toBeNull();
  });

  it('falls back to the environment and reports booleans only', async () => {
    process.env.ANTHROPIC_API_KEY = 'from-env';
    expect(getSecret('anthropic')).toBe('from-env');
    const status = secretsStatus();
    expect(status.anthropic).toBe(true);
    expect(Object.values(status).every((v) => typeof v === 'boolean')).toBe(true);
  });

  it('ignores environment variables in a packaged build, but a stored key still works', async () => {
    const env = { ANTHROPIC_API_KEY: 'from-env' };
    expect(getSecret('anthropic', { isPackaged: true, env })).toBeNull();
    expect(getSecret('anthropic', { isPackaged: false, env })).toBe('from-env');
    expect(secretsStatus({ isPackaged: true, env }).anthropic).toBe(false);
    await setSecret('anthropic', 'stored');
    expect(getSecret('anthropic', { isPackaged: true, env })).toBe('stored');
  });

  it('loads a .env file only in unpackaged builds', () => {
    const load = vi.fn();
    expect(loadDevEnvFile(true, load)).toBe(false);
    expect(load).not.toHaveBeenCalled();
    expect(loadDevEnvFile(false, load)).toBe(true);
    expect(load).toHaveBeenCalledTimes(1);
    expect(
      loadDevEnvFile(false, () => {
        throw new Error('ENOENT');
      }),
    ).toBe(false);
  });

  it('redacts a key that came from the environment fallback (unpackaged)', () => {
    const env = { OPENAI_API_KEY: ENV_KEY };
    const msg = `Incorrect API key provided: ${ENV_KEY}`;
    const out = redactStoredSecrets(msg, { isPackaged: false, env });
    expect(out).not.toContain(ENV_KEY);
    expect(out).toContain('[redacted]');
  });

  it('does not use or redact environment values in a packaged build', () => {
    const env = { OPENAI_API_KEY: ENV_KEY };
    const rt = { isPackaged: true, env };
    expect(getSecret('openai', rt)).toBeNull();
    expect(redactStoredSecrets(`echo ${ENV_KEY}`, rt)).toBe(`echo ${ENV_KEY}`);
  });

  it('still redacts stored keys in a packaged build', async () => {
    await setSecret('openai', 'sk-stored-999');
    expect(redactStoredSecrets('bad key sk-stored-999', { isPackaged: true, env: {} })).toBe('bad key [redacted]');
  });

  it('gives the account token no environment fallback', () => {
    const env = { HOWDUNNIT_SERVER_URL: 'http://127.0.0.1:8787', HOWDUNNIT_API_KEY: ENV_KEY, howdunnit: ENV_KEY };
    expect(getSecret('howdunnit', { isPackaged: false, env })).toBeNull();
  });

  it('redacts the token inside a stored { origin, token } value', async () => {
    const token = ['tok', 'abc123'].join('-');
    await setSecret('howdunnit', JSON.stringify({ origin: 'https://api.howdunnit.com', token }));
    const out = redactStoredSecrets(`failed with ${token} at x`, { isPackaged: true, env: {} });
    expect(out).toContain('[redacted]');
    expect(out).not.toContain(token);
  });

  it.each(['anthropic', 'openai', 'gemini', 'deepgram', 'openai-compatible'])(
    'replaces the stored %s key with the [redacted] marker',
    async (id) => {
      const stored = `stored-${id}-key-0123456789`;
      await setSecret(id, stored);
      const out = redactStoredSecrets(`request failed for ${stored} (retry)`, { isPackaged: true, env: {} });
      expect(out).toBe('request failed for [redacted] (retry)');
    },
  );

  it('starts empty instead of crashing on a corrupt vault', async () => {
    writeFileSync(join(h.dir, 'secrets.json'), '{not json');
    await initSecrets();
    expect(getSecret('anthropic')).toBeNull();
  });

  it('refuses to store a key when OS encryption is unavailable (fails closed)', async () => {
    vi.mocked(safeStorage.isAsyncEncryptionAvailable).mockResolvedValueOnce(false);
    await expect(setSecret('anthropic', 'sk-ant-SECRET')).rejects.toThrow(/not saved/);
    expect(getSecret('anthropic')).toBeNull();
    expect(existsSync(join(h.dir, 'secrets.json'))).toBe(false);
  });

  it('keeps both keys when two saves run at the same time', async () => {
    await Promise.all([setSecret('anthropic', 'sk-a'), setSecret('deepgram', 'dg-d')]);
    await initSecrets(); // restart: only what reached the disk survives
    expect(getSecret('anthropic')).toBe('sk-a');
    expect(getSecret('deepgram')).toBe('dg-d');
  });

  it('does not report a key as saved when writing the vault fails', async () => {
    mkdirSync(join(h.dir, 'secrets.json')); // a directory where the file should be: every write fails
    await expect(setSecret('anthropic', 'sk-x')).rejects.toThrow();
    expect(getSecret('anthropic')).toBeNull();
  });

  it('opens with an empty vault when the file holds null', async () => {
    writeFileSync(join(h.dir, 'secrets.json'), 'null');
    await expect(initSecrets()).resolves.toBeUndefined();
    expect(getSecret('anthropic')).toBeNull();
  });

  it('can save into a vault file that has no entries field', async () => {
    writeFileSync(join(h.dir, 'secrets.json'), '{}');
    await initSecrets();
    await setSecret('anthropic', 'sk-1');
    await initSecrets();
    expect(getSecret('anthropic')).toBe('sk-1');
  });
});

describe('secrets vault write safety', () => {
  it('a read error other than ENOENT makes the save fail and leaves the file untouched', async () => {
    await setSecret('anthropic', 'sk-keep');
    const before = readFileSync(join(h.dir, 'secrets.json'));
    h.failRead = 'EBUSY';
    await expect(setSecret('deepgram', 'dg-new')).rejects.toThrow(/not saved/);
    h.failRead = null;
    expect(readFileSync(join(h.dir, 'secrets.json')).equals(before)).toBe(true);
    expect(getSecret('deepgram')).toBeNull();
  });

  it('a corrupt vault is backed up before it is replaced', async () => {
    writeFileSync(join(h.dir, 'secrets.json'), '{not json');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await setSecret('anthropic', 'sk-new');
    expect(readFileSync(join(h.dir, 'secrets.json.bak'), 'utf8')).toBe('{not json');
    await initSecrets();
    expect(getSecret('anthropic')).toBe('sk-new');
  });
});
