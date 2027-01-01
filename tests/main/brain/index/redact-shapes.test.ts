import { describe, expect, it } from 'vitest';
import { redactPatterns } from '../../../../src/main/brain/index/redact';
import { REGEX_BACKTRACK_CEILING_MS } from '../../../helpers/regex-ceiling';

// Built at runtime so secret scanners never see a literal credential in this repo.
const j = (...p: string[]) => p.join('');
const plain = j('Quiet', 'Harbour', 'Lantern');
const hex = j('0a1b2c3d', '4e5f6a7b', '8c9d0e1f', '2a3b4c5d');
const blob = j('LS0tLS1CRUdJTi', 'Qx8Zr2Lm5Np7Tv9Wb3Yd6Fh1Jk4Mn8', 'Pq0Rs2Tu5Vw7Xy9');
const discord = j('AbCdEfGhIjKlMnOp', 'QrStUvWxYz_0123456789-abcdefgh');
const google = j('GOCSPX', '-', 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9v');
const hf = j('hf', '_', 'AbCdEfGhIjKlMnOpQrStUvWxYzAbCdEfGh');
const xapp = j('xapp', '-1-', 'A0123456789-1234567890123-', 'abcdef0123456789abcdef0123456789');
const whsec = j('whsec', '_', 'AbC3dEfG5hIjK7mNoP9qRsT1uVwX2yZa');
const bearer = j('kQzRwPbTnXcV', 'mLdHsGfJyAeUiOqWr');

describe('more shapes of keys and passwords', () => {
  it.each<[string, string, string]>([
    ['a password in an address with no user name', `redis://:${plain}@cache.internal:6379/0`, plain],
    ['a key under a name ending in -data', `    client-key-data: ${blob}`, blob],
    ['curl -u', `curl -u admin:${plain} https://api.example.com/v1`, plain],
    ['curl with -u behind other flags', `curl -sSf -X GET -u "admin:${plain}" https://api.example.com`, plain],
    ['curl -su attached', `curl -suadmin:${plain} https://api.example.com`, plain],
    ['curl --user over two lines', `curl https://api.example.com \\\n  --user=deploy:${plain}`, plain],
    ['a Discord webhook', `post to https://discord.com/api/webhooks/123456789012345678/${discord}`, discord],
    ['an older Discord webhook address', `https://discordapp.com/api/v10/webhooks/12345/${discord}`, discord],
    ['a Sentry DSN', `dsn: "https://${hex}@o123456.ingest.us.sentry.io/4501234"`, hex],
    ['a Sentry DSN with a secret half', `https://${hex}:${hex}@sentry.example.com/errors/42`, hex],
    ['a Google OAuth client secret', `the secret is ${google}.`, google],
    ['a Hugging Face token', `login with ${hf} first`, hf],
    ['a Slack app token', `socket mode uses ${xapp}`, xapp],
    ['a webhook signing secret', `verify with ${whsec}`, whsec],
    ['a Bearer token without a digit', `Authorization: Bearer ${bearer}`, bearer],
  ])('redacts %s', (_what, text, secret) => {
    const out = redactPatterns(text);
    expect(out).not.toContain(secret);
    expect(out).toContain('[REDACTED:');
    expect(out.split('\n')).toHaveLength(text.split('\n').length);
  });

  const spaced = `${plain} and ${hex}`;
  it.each<[string, string]>([
    ['a quoted password with blanks', `curl -u "admin:${spaced}" https://api.example.com`],
    ['a quoted password with blanks, in single quotes', `curl --user 'admin:${spaced}' https://api.example.com`],
    ['a password quoted on its own', `curl -u admin:"${spaced}" https://api.example.com`],
    ['a proxy password', `curl -U admin:${plain} -x proxy:8080 https://api.example.com`],
    ['a proxy password, long form', `curl --proxy-user "admin:${spaced}" https://api.example.com`],
    ['a proxy password behind other flags', `curl -sU admin:${plain} https://api.example.com`],
    ['curl as a list of words', `["curl","-u","admin:${plain}"]`],
    ['curl as a list of words, with blanks', `run(['curl', '-s', '--user', 'admin:${spaced}', url])`],
    ['curl as a list over lines', `CMD [\n  "curl",\n  "-U",\n  "admin:${plain}"\n]`],
    ['curl as a list with the value attached', `["curl","--user=admin:${plain}"]`],
    ['a password behind a user name that is a variable', `curl -u "$USER:${plain}" https://api.example.com`],
    ['the same in braces', `curl -u \${USER}:${plain} https://api.example.com`],
  ])('redacts %s', (_what, text) => {
    const out = redactPatterns(text);
    for (const part of [plain, hex]) expect(out).not.toContain(part);
    expect(out).toContain('[REDACTED:cli-credential]');
    // What follows the password stays.
    if (text.endsWith('https://api.example.com')) expect(out).toContain(' https://api.example.com');
    expect(out.split('\n')).toHaveLength(text.split('\n').length);
  });

  it('keeps the user name of a curl command', () => {
    expect(redactPatterns(`curl -u admin:${plain} https://x.test`)).toContain('-u admin:[REDACTED:cli-credential] ');
  });

  it.each([
    'redis://:@localhost:6379',
    'open http://localhost:3000/@vite/client',
    'client-key-data: <base64 of the client key>',
    'const monkey-data = loadTheWholeSetOfRowsFromDisk',
    'curl -u "$USER:$PASSWORD" https://api.example.com',
    'curl -u <user>:<password> https://api.example.com',
    'curl -u username:password https://api.example.com',
    'curl -u admin https://api.example.com',
    'curl -u "<user>:<your password>" https://api.example.com',
    'curl -u "$USER:${PASSWORD}" -U "$PROXY_USER:$PROXY_PASSWORD" https://api.example.com',
    '["curl","-u","$USER:$PASSWORD"]',
    '["curl","-u","username:password"]',
    '["curl","-s","https://api.example.com"]',
    'sign in with curl -u name:password. Then check the reply',
    'curl --user-agent "probe:1.0" https://api.example.com',
    'curl --url https://api.example.com:443/path',
    'git push -u origin main:main',
    'https://discord.com/api/webhooks/<id>/<token>',
    'see https://docs.sentry.io/platforms/42',
    'https://<key>@o0.ingest.sentry.io/0',
    'set GOCSPX- secrets in the console',
    'from huggingface_hub import hf_hub_download',
    'the hf_token_from_the_environment variable',
    'an app-level token starts with xapp-',
    'whsec_your_signing_secret',
    'Authorization: Bearer YOUR_ACCESS_TOKEN_GOES_HERE',
    'Authorization: Bearer accessTokenFromTheSecureStore',
    'the Bearer authentication/authorization scheme',
    'headers.set("Authorization", `Bearer ${accessToken}`)',
  ])('keeps %s', (text) => {
    expect(redactPatterns(text)).toBe(text);
  });

  it('stays quick on long runs that only start like these', () => {
    const text = `${'curl" -u " , "'.repeat(4000)}${'curl -u "a: '.repeat(4000)}${'curl '.repeat(4000)}${'Bearer aB'.repeat(4000)} ${'://'.repeat(20000)}`;
    const started = performance.now();
    redactPatterns(text);
    expect(performance.now() - started).toBeLessThan(REGEX_BACKTRACK_CEILING_MS);
  });
});
