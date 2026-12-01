import { describe, it, expect } from 'vitest';
import { redactPatterns, redactTexts } from '../../../../src/main/brain/index/redact';
import { REGEX_BACKTRACK_CEILING_MS } from '../../../helpers/regex-ceiling';

// Built at runtime so secret scanners never see a literal credential in this repo.
const j = (...p: string[]) => p.join('');
const S: Record<string, string> = {
  awsKeyId: j('AKIA', 'Z7Q2X9W3KQ4MP8RT'),
  awsSecret: j('wJalrXUtnFEMI/K7MDENG/', 'bPxRfiCYEXAMPLEKEY12'),
  githubToken: j('ghp_', 'a1B2'.repeat(9)),
  githubPat: j('github_pat_', '11ABCDEFG0', 'x7'.repeat(30)),
  slack: j('xoxb-', '1234567890-', '1234567890-', 'abcdefghijklmnopqrstuvwx'),
  anthropic: j('sk-ant-', 'api03-', 'A1b2C3d4'.repeat(11), 'AA'),
  openai: j('sk-', 'proj-', 'B2c3D4e5'.repeat(6)),
  npm: j('npm_', 'C3d4'.repeat(9)),
  jwt: j(
    'eyJhbGciOiJIUzI1NiJ9',
    '.',
    'eyJzdWIiOiIxMjM0NTY3ODkwIn0',
    '.',
    'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
  ),
  deepgram: j('9f3a', 'c1d2'.repeat(9)),
  password: j('hunter', '2', 'Secret!'),
  tokenHeader: j('Zx9', 'Yw8Vu7Ts6Rq5Po4Nm3'),
  storageKey: j('Zm9v', 'YmFy'.repeat(10), '=='),
  pemBody: j('MIIEvQIBADANBgkqhkiG9w0B', 'AQEFAASC'),
  bareKey: j('XYZ_', 'Qe7RtY3uIoP9aSdF', '_', '42Fg8HjK1LzXc5VbNm0Qw2Er4Ty6U'),
  googleKey: j('AIza', 'Sy', 'D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T'),
  sasSig: j('Qx8Zr2Lm5Np7Tv9W', 'b3Yd6Fh1Jk4Mn8Pq0Rs2Tu5Vw7Xy9%3D'),
  entraSecret: j('abC', '8Q~', 'xY1-zW2.vU3_tS4~rQ5pO6nM7lK8jI9hG'),
};
const DOC = [
  `export AWS_ACCESS_KEY_ID=${S.awsKeyId}`,
  `aws_secret_access_key = ${S.awsSecret}`,
  `git clone https://x-access-token:${S.githubToken}@github.com/example/app.git`,
  `GH_TOKEN=${S.githubPat}`,
  `slack webhook bot: ${S.slack}`,
  `{"apiKey": "${S.anthropic}"}`,
  `OPENAI_API_KEY="${S.openai}"`,
  `//registry.npmjs.org/:_authToken=${S.npm}`,
  `Authorization: Bearer ${S.jwt}`,
  `DEEPGRAM_API_KEY=${S.deepgram}`,
  `db password: "${S.password}"`,
  `curl -H "Authorization: Token ${S.tokenHeader}" https://api.example.com`,
  `DefaultEndpointsProtocol=https;AccountName=example;AccountKey=${S.storageKey};EndpointSuffix=core.windows.net`,
  `postgres://app:${S.password}@db.internal:5432/app`,
  j('-----BEGIN ', 'PRIVATE KEY-----\n', S.pemBody, '\n-----END ', 'PRIVATE KEY-----'),
  `key = "${S.bareKey}"`,
  `maps loaded with ${S.googleKey} in the page`,
  `https://example.blob.core.windows.net/exports/run.csv?sv=2024-11-04&sp=r&se=2026-12-01&sig=${S.sasSig}`,
  `the app registration's client secret is ${S.entraSecret} until March`,
].join('\n');

// Deterministic PEM-shaped key body: 64-character base64 lines mixing cases and digits.
function keyLines(n: number, seed = 7): string[] {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let x = seed;
  return Array.from({ length: n }, () =>
    Array.from({ length: 64 }, () => abc[((x = (Math.imul(x, 1103515245) + 12345) >>> 0) >>> 24) & 63]).join(''),
  );
}
const PEM_HEAD = j('-----BEGIN ', 'RSA PRIVATE KEY-----');
const PEM_TAIL = j('-----END ', 'RSA PRIVATE KEY-----');

describe('redactPatterns: keys and credentials that arrive in pieces or without digits', () => {
  it('redacts a private key cut off before its END line, or a key tail without its BEGIN line', () => {
    const body = keyLines(20);
    const head = redactPatterns([PEM_HEAD, ...body.slice(0, 12)].join('\n'));
    const tail = redactPatterns([...body.slice(12), PEM_TAIL].join('\n'));
    for (const line of body) expect(head + tail).not.toContain(line);
  });

  it('keeps line numbers when it redacts a whole key', () => {
    const text = ['line 1', PEM_HEAD, ...keyLines(5), PEM_TAIL, 'line 9'].join('\n');
    const out = redactPatterns(text);
    expect(out.split('\n')).toHaveLength(9);
    expect(out.split('\n')[8]).toBe('line 9');
  });

  it('redacts quoted, env-style and command-line secrets even without digits', () => {
    const v = {
      env: j('keyboardcat', 'supersecret'),
      envPass: j('bluewhales', 'inging'),
      json: j('CorrectHorse', 'BatteryStaple'),
      flag: j('Summer', '2026', 'Deploy!'),
      shortP: j('Xy8Q~', 'aB3dE5fG7hJ9kL1mN'),
      suffixed: j('django-insecure-', 'abcdefghijklmnop'),
      prod: j('CorrectHorse', 'Battery'),
      markerTail: j('moresecret', 'tail'),
    };
    const out = redactPatterns(
      [
        `SESSION_SECRET=${v.env}`,
        `export SMTP_PASS=${v.envPass}`,
        `{"SqlPassword":"${v.json}"}`,
        `docker login registry.example.com --username ci --password ${v.flag}`,
        `az login --service-principal -u 1234 -p ${v.shortP} --tenant contoso`,
        `SECRET_KEY = "${v.suffixed}"`,
        `db_password_prod: "${v.prod}"`,
        `PASSWORD=${j('sk-', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ')}.${v.markerTail}`,
      ].join('\n'),
    );
    for (const [name, secret] of Object.entries(v)) expect(out, name).not.toContain(secret);
  });
});

describe('redactTexts', () => {
  it('removes every secret in the leak corpus', async () => {
    const [out] = await redactTexts([DOC]);
    for (const [name, secret] of Object.entries(S)) expect(out, name).not.toContain(secret);
  });

  it('keeps the label so redacted lines stay searchable', async () => {
    expect(await redactTexts([`DEEPGRAM_API_KEY=${S.deepgram}`])).toEqual(['DEEPGRAM_API_KEY=[REDACTED:assignment]']);
  });

  it('leaves ordinary engineering text alone', async () => {
    const text = [
      'commit c5bc809 replaced the scoring rule',
      'const token = process.env.API_TOKEN',
      'python scripts/deploy.py --what code --env prod',
      'Token refreshAccessTokenHandler retries twice',
      'ServiceKey: "3f2b9c1e-8a4d-4f6b-9c2e-1a7d5e8f0b3c"', // made-up GUID, gitleaks:allow
      'cacheKey = "user_profile_settings_v2_extended_name"',
      'mkdir -p src/main && ssh -p 2222 deploy@host',
      '  password: string;',
      "tokenize='porter unicode61 remove_diacritics 2'",
      'echo $TOKEN | docker login --password-stdin',
      [
        '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b',
        '2c26b46b68ffc68ff99b453c1d30413413422d70',
        'fcde2b2edba56bf408601fb721fe9b5c338d10ee',
      ].join('\n'),
    ].join('\n');
    expect(await redactTexts([text])).toEqual([text]);
  });

  it('redacts a URL password that contains a raw @', async () => {
    const pw = j('p@ss', '9', 'word');
    const [out] = await redactTexts([`git remote add origin https://deploy:${pw}@git.example.com/example/app.git`]);
    expect(out).toBe('git remote add origin https://deploy:[REDACTED:url-credentials]@git.example.com/example/app.git');
  });

  it('still redacts a key whose label follows a rejected value, or whose value contains "="', async () => {
    const chained = j('Zq8Wx', '7Vb6Nm5Lk4Jh3Gf2Ds1Aq0Pw9Oe8Ir7Ut6Yy5Tt4Rr3');
    const padded = j('Ab1Cd2Ef3Gh4', '=', 'Ij5Kl6Mn7Op8Qr9St0Uv1Wx2Yz3Ab4Cd5');
    const [out] = await redactTexts([`a_key=${'x'.repeat(40)}_key=${chained}\nsigning_key: ${padded}`]);
    expect(out).not.toContain(chained);
    expect(out).not.toContain(padded.slice(13));
  });

  it('redacts a URL password even when the scheme is unusually long', async () => {
    const pw = j('Long', '7', 'Scheme');
    const [out] = await redactTexts([`${'x'.repeat(30)}://admin:${pw}@db.internal/app`]);
    expect(out).not.toContain(pw);
  });

  it('stays fast on long runs of identifier characters and repeated labels (no catastrophic backtracking)', () => {
    for (const text of [
      `${'a'.repeat(20)}.`.repeat(5000),
      'token='.repeat(20000),
      'akey='.repeat(20000),
      'eyJ-'.repeat(50000),
      `${'B'.repeat(70)}\n`.repeat(3000),
    ]) {
      const started = performance.now();
      expect(redactPatterns(text)).toBe(text);
      expect(performance.now() - started, text.slice(0, 12)).toBeLessThan(REGEX_BACKTRACK_CEILING_MS);
    }
  });

  it('ignores secretlint-disable comments, so one document cannot switch scanning off for the next', async () => {
    const stripe = j('sk_', 'live_', 'Zx9Yw8Vu7Ts6Rq5Po4Nm3Lk2');
    const out = await redactTexts([
      '// secretlint-disable',
      `curl -u ${stripe}: https://api.stripe.com/v1/charges`,
      `slack bot ${S.slack}`,
    ]);
    expect(out[1]).not.toContain(stripe);
    expect(out[2]).not.toContain(S.slack);
  });

  it('redacts each text of a batch independently and keeps their order', async () => {
    const out = await redactTexts(['first', `slack: ${S.slack}`, 'third']);
    expect(out[0]).toBe('first');
    expect(out[1]).not.toContain(S.slack);
    expect(out[2]).toBe('third');
  });
});

describe('token shapes without word boundaries', () => {
  const body = {
    slack: ['xoxb-', '123456789012', '-', '123456789012', '-', 'abcdefghijklmnopqrstuvwx'].join(''),
    npm: ['npm_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join(''),
    sendgrid: ['SG.', 'abcdefghijklmnopqrstuv', '.', 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG'].join(''),
    webhook: ['https://hooks.slack.com/services/', 'T0123ABCD', '/B0123ABCD/', 'a1b2c3d4e5f6a7b8c9d0e1f2'].join(''),
  };
  it.each(Object.entries(body))('redacts %s even between underscores or glued to a name', (_n, secret) => {
    for (const text of [`## _${secret}_`, `export const x${secret}y = 1;`, `a_${secret}`]) {
      const out = redactPatterns(text);
      expect(out, text).not.toContain(secret.slice(secret.length - 20));
      expect(out).toContain('[REDACTED:');
    }
  });
});

describe('redactTexts keeps line numbers', () => {
  it('leaves the same number of line breaks when a secretlint match spans lines', async () => {
    const pemHead = ['-----BEGIN', 'OPENSSH', 'PRIVATE', 'KEY-----'].join(' ');
    const pemFoot = ['-----END', 'OPENSSH', 'PRIVATE', 'KEY-----'].join(' ');
    const pemBodyA = 'A'.repeat(60);
    const pemBodyB = 'B'.repeat(14);
    const text = ['a', pemHead, pemBodyA, pemBodyB, pemFoot, 'z'].join('\n');
    const [out] = await redactTexts([text]);
    expect(out.split('\n').length).toBe(text.split('\n').length);
    expect(out).toContain('z');
  });
});
