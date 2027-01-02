import { describe, expect, it } from 'vitest';
import { namesSecretFile, pathVerdicts } from '../../../../src/main/brain/index/path-policy';
import { userExcluder } from '../../../../src/main/brain/index/repo';
import { SECRET_SHAPES } from '../../../helpers/secret-shapes';

describe('pathVerdicts', () => {
  const none = (): boolean => false;
  it('gives each path the first rule that refuses it, in the skip-count order', async () => {
    const shape = SECRET_SHAPES.npmToken;
    const v = await pathVerdicts(
      [`src/${shape}/a.ts`, '.env', 'private/notes.md', 'src/ok.ts'],
      userExcluder(['private']),
    );
    expect(v).toEqual(['secret-path', 'secret-file', 'excluded-by-you', 'ok']);
  });
  it('refuses a path whose only credential is in a file name', async () => {
    expect(await pathVerdicts([`docs/${SECRET_SHAPES.slackToken}.md`], none)).toEqual(['secret-path']);
  });
  it('refuses a path whose credential was already replaced by a redaction marker', async () => {
    expect(await pathVerdicts(['src/[REDACTED:npm-token]/inner.ts'], none)).toEqual(['secret-path']);
  });
  it('refuses a path with a marker whose id has digits, such as a secretlint id', async () => {
    expect(await pathVerdicts(['src/[REDACTED:1password]/inner.ts'], none)).toEqual(['secret-path']);
  });
  it('keeps the order and length of its input, duplicates included', async () => {
    expect(await pathVerdicts(['a.ts', 'a.ts', '.env'], none)).toEqual(['ok', 'ok', 'secret-file']);
  });
});

describe('more credential files', () => {
  it.each([
    'kubeconfig',
    'deploy/kubeconfig',
    'kubeconfig.yaml',
    'staging.kubeconfig',
    'service-account.json',
    'keys/service-account-prod.json',
    'serviceAccountKey.json',
    'client_secret_1234.apps.json',
    'gcp-key.json',
    'service_account.json',
    'keys/service_account_prod.json',
    'firebase-adminsdk-a1b2c.json',
    'config/my-app-firebase-adminsdk-a1b2c-0123456789.json',
    '.ssh/hosts.schema.json',
    '.dev.vars',
    'worker/.dev.vars.production',
    '.vault-token',
    '_netrc',
    '.my.cnf',
    'AuthKey_ABC123.p8',
    'passwords.kdbx',
    'vpn/office.ovpn',
    'public/wp-config.php',
  ])('refuses %s', async (rel) => {
    expect(await pathVerdicts([rel], () => false)).toEqual(['secret-file']);
  });

  it.each([
    'src/kubeconfig.ts',
    'docs/service-accounts.md',
    'src/serviceAccount.ts',
    'wp-config-sample.md',
    'dev.vars.md',
    'schema.p8s',
    'service-account.schema.json',
    'service_account.schema.json',
    'credentials.schema.json',
    'secrets.schema.json',
    'config/client_secret.schema.json',
  ])('keeps %s', async (rel) => {
    expect(await pathVerdicts([rel], () => false)).toEqual(['ok']);
  });

  it('takes a schema for no secret where a word out of a command names it', () => {
    expect(namesSecretFile('config/secrets.schema.json')).toBe(false);
  });

  it('takes the word kubeconfig in a sentence or a command for a word', () => {
    expect(namesSecretFile('kubeconfig')).toBe(false);
    expect(namesSecretFile('~/clusters/kubeconfig')).toBe(true);
  });
});
