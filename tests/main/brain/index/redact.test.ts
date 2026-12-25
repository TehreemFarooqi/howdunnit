import { describe, it, expect } from 'vitest';
import { redactPatterns, redactShown, isSettingsFile, redactTexts } from '../../../../src/main/brain/index/redact';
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

  it.each([
    ['digitalocean', j('dop_v1_', '0123456789abcdef'.repeat(4))],
    ['doppler', j('dp.pt.', 'a1B2c3D4'.repeat(5), 'e5F')],
  ])('removes a token of %s written without a name', async (id, secret) => {
    expect(await redactTexts([`try ${secret} now`])).toEqual([`try [REDACTED:${id}] now`]);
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

describe('passwords without quotes and without a digit', () => {
  const horse = j('correct', '-horse', '-battery');
  const word = j('Tr0ub', 'adour').replace('0', 'o');

  it.each(['password', 'DB_PASSWD', 'redis.pwd', 'passphrase', 'spring.datasource.password'])(
    'takes the rest of the line after %s in a file of settings',
    (name) => {
      expect(redactPatterns(`  ${name}: ${word} # note\nnext: 1`, true)).toBe(
        `  ${name}: [REDACTED:assignment]\nnext: 1`,
      );
      // Some of these are also a connection string's, whose own rule names them so.
      expect(redactPatterns(`${name}=changeme\nnext=1`, true)).toMatch(/^[\w.-]+=\[REDACTED:[a-z-]+\]\nnext=1$/);
    },
  );

  it.each([
    'secret: my-release-tls',
    '  imagePullSecret: regcred-registry',
    '  token: serviceAccountToken',
    'client_secret_field: clientSecretKey',
    'apiKey: abcdefghijkl',
    'private_key: correcthorse',
    'secretName: my-release-db-credentials',
    'auth_secret: AuthSecretName',
    'csrf_token: X-CSRF-Token-Header',
  ])('keeps %s, which names something', (line) => {
    expect(redactPatterns(line, true)).toBe(line);
  });

  it.each([
    ['- "POSTGRES_PASSWORD=otelpassword"', '- "POSTGRES_PASSWORD=[REDACTED:assignment]"'],
    ["- 'DB_PASSWORD=otelpassword'", "- 'DB_PASSWORD=[REDACTED:assignment]'"],
    ['command: ["--db_password=abcdefghij"]', 'command: ["--db_password=[REDACTED:assignment]"]'],
    ['- POSTGRES_PASSWORD=otelpassword', '- POSTGRES_PASSWORD=[REDACTED:assignment]'],
  ])('leaves the quote behind the value of %s', (line, out) => {
    expect(redactPatterns(line, true)).toBe(out);
  });

  it.each([
    '- "POSTGRES_PASSWORD=${POSTGRES_PASSWORD}"',
    "- 'DB_PASSWORD=$DB_PASSWORD'",
    '- "REDIS_PASSWORD=${REDIS_PASSWORD:-}"',
    '- "REDIS_PASSWORD=${REDIS_PASSWORD:-$REDIS_PASS}"',
    'test: ["CMD", "mysqladmin", "-ppassword=$MYSQL_ROOT_PASSWORD"]',
    'password: {{ .Values.auth.password | quote }}',
    'password: {{ required "x" .Values.password }}',
    'password: {{ .Values.password | default "" }}',
    '  password: {{ .Values.password | b64enc | quote }}',
  ])('keeps the reference in %s', (line) => {
    expect(redactPatterns(line, true)).toBe(line);
  });

  it.each([
    ['password: {{ .Values.password | default "changeme123" }}', 'password: [REDACTED:assignment]'],
    ['password: ${DB_PASSWORD:="changeme123"}', 'password: [REDACTED:assignment]'],
    ['- "PASSWORD: ${DB_PASSWORD:-changeme123}"', '- "PASSWORD: [REDACTED:assignment]"'],
  ])('takes the default of %s', (line, out) => {
    expect(redactPatterns(line, true)).toBe(out);
  });

  it.each([
    'password: ${DB_PASSWORD}',
    'password: $DB_PASSWORD',
    'password: $(cat /run/pw)',
    'token: ${{ secrets.GITHUB_TOKEN }}',
    'password: <your-password>',
    'password: !Ref DatabasePassword',
    'password: *defaultPassword',
    'password: %(database_password)s',
    'token: /var/run/secrets/kubernetes.io/serviceaccount/token',
    'private_key: ./certs/server-key',
    'private_key: ~/keys/deploy',
    'private_key: C:\\keys\\deploy',
    'token: https://auth.example.com/oauth/token',
    'secretName: billing-database',
    'tokenTTL: thirty-minutes',
    'password: true',
    'password: none',
    'password: abc',
    'password:\n  valueFrom: elsewhere',
  ])('keeps %s, which points elsewhere or holds nothing', (line) => {
    expect(redactPatterns(line, true)).toBe(line);
  });

  it.each([
    'password: null # set in the environment',
    'password: ~  # from vault',
    'password: # set in the environment',
    'password: false\t# at the first start',
    'password: $DB_PASSWORD # or ${OTHER:-changeme123}',
  ])('keeps %s, whose value ends at the comment', (line) => {
    expect(redactPatterns(line, true)).toBe(line);
  });

  it.each([
    ['a default of Compose', '${DB_PASSWORD:-correct-horse-battery}'],
    ['a default without a colon', '${DB_PASSWORD-correct-horse-battery}'],
    ['a default of Spring', '${db.password:correct-horse-battery}'],
    ['a default behind a provider', '${env:DB_PASSWORD:-correct-horse-battery}'],
    ['a brace', '{correct-horse-battery'],
    ['a bracket', '[correct-horse-battery'],
    ['an ampersand', '&correct;horse,battery'],
    ['blanks', 'correct horse battery'],
    ['commas', 'correct,horse,battery'],
    ['closing brackets', 'correct}horse]battery'],
    ['short words that are long together', 'a b c d e'],
    ['more characters than are looked at', `${'ab '.repeat(400)}end`],
  ])('takes the whole value that holds %s', (_what, value) => {
    expect(redactPatterns(`password: ${value}`, true)).toBe('password: [REDACTED:assignment]');
  });

  it.each([
    'password: ${env:DB_PASSWORD}',
    'password: ${file:/run/secrets/db}',
    'password: ${DB_PASSWORD:?set it first}',
    'password: ${db.password:}',
    'password: ${PASSWORD:-${FALLBACK_PASSWORD}}',
    'password: ${USER_PART}${OTHER_PART}',
    'token: ${HOME}/.config/deploy-token',
    'password: {{ include "chart.password" . | quote }}',
    'password: <the password of the database>',
    'password: !Sub ${DatabasePassword}',
    'password: !secret database_password',
    'password: ${DB_PASSWORD} # from the vault',
  ])('keeps %s, whose whole value points elsewhere', (line) => {
    expect(redactPatterns(line, true)).toBe(line);
  });

  it.each([
    'header="$(printf \'x-access-token:%s\' "$GH_TOKEN" | base64)"',
    '# The push cannot use GITHUB_TOKEN: pushes made with it start nothing.',
    'url: Host=db;Password=[REDACTED:connection-string];Database=shop',
    'git push https://x-access-token:[REDACTED:url-credentials]@github.com/example/app.git',
  ])('ends the value at a blank or a sign where the name does not begin a setting: %s', (line) => {
    expect(redactPatterns(line, true)).toBe(line);
  });

  it.each([
    '  - DB_PASSWORD=correct horse battery',
    'export DB_PASSWORD=correct horse battery',
    ';db_password = correct horse battery',
    '  "password": correct horse battery',
  ])('takes the rest of the line in %s', (line) => {
    expect(redactPatterns(line, true)).toBe(line.replace('correct horse battery', '[REDACTED:assignment]'));
  });

  it('leaves what a setting takes from a command as other texts have it', () => {
    const line = 'TOKEN=$(cat /var/run/secrets/kubernetes.io/serviceaccount/token)';
    expect(redactPatterns(line, true)).toBe(redactPatterns(line));
  });

  it('takes words joined by dashes in any other text, up to the end of the line or the next blank', () => {
    for (const name of ['password', 'passwd', 'pwd', 'passphrase', 'ADMIN_PASSWORD']) {
      expect(redactPatterns(`${name}: ${horse}`)).toBe(`${name}: [REDACTED:assignment]`);
      expect(redactPatterns(`with ${name}: ${horse} set`)).toBe(`with ${name}: [REDACTED:assignment] set`);
    }
  });

  it.each([
    'token: accessToken',
    'password: this.password',
    'password: readPassword(prompt)',
    'password: PasswordInput',
    'const password: string = user_password',
    'password: form-values.password',
    'password: new-password;',
    'token: next-page-token',
    'secret: billing-database',
    'password: changeme',
    'password:\ncorrect-horse',
  ])('keeps %s in code and prose', (line) => {
    expect(redactPatterns(line)).toBe(line);
  });

  it('is told which text is one of settings', async () => {
    const line = `password: ${word}`;
    expect(await redactTexts([line])).toEqual([line]);
    expect(await redactTexts([line], true)).toEqual(['password: [REDACTED:assignment]']);
  });

  it.each([
    'a.yaml',
    'deploy/values.yml',
    'app.properties',
    'php.ini',
    'nginx.conf',
    'setup.cfg',
    'my.cnf',
    'prod.env',
    'config.toml',
    'env.example',
    'values.yaml.tmpl',
  ])('counts %s as a file of settings', (rel) => {
    expect(isSettingsFile(rel)).toBe(true);
  });

  it.each([
    'locales/en.yaml',
    'app/locale/de.properties',
    'src/i18n/fr.yml',
    'l10n/a.ini',
    'lang/ur.yaml',
    'translations/x.toml',
  ])('counts %s, whose values are sentences for people, as none', (rel) => {
    expect(isSettingsFile(rel)).toBe(false);
  });

  it.each(['env.ts', 'src/config.py', 'README.md', 'package.json', 'yaml.go'])('counts %s as none', (rel) => {
    expect(isSettingsFile(rel)).toBe(false);
  });

  it('stays fast on a million characters made to be slow', () => {
    for (const unit of [
      'password:',
      'password: *',
      'password:          ',
      'token=a/',
      'password=aaaa-aaaa-aaaa-',
      'password: a-a-a-a-a-a_ ',
      'password: ${a:',
      'password: {{ {{',
      'password:          #',
      'password: a          ',
      '{password: ${',
      `secret: ${'a/'.repeat(300)}! `,
      'pwd pwd= ',
    ]) {
      const text = unit.repeat(Math.ceil(1_000_000 / unit.length));
      for (const settings of [true, false]) {
        const started = performance.now();
        redactPatterns(text, settings);
        expect(performance.now() - started, `${unit.slice(0, 20)} ${settings}`).toBeLessThan(
          REGEX_BACKTRACK_CEILING_MS,
        );
      }
    }
  });
});

describe('a password bound to its name in the ways languages have', () => {
  const word = j('blue', 'whales');
  const short = j('hunt', 'er2');
  const mark = '[REDACTED:assignment]';

  it.each([
    'dbPassword := "@"',
    "'password' => '@',",
    ':password => "@"',
    '"client_secret" => "@"',
    "const p = process.env.DB_PASSWORD ?? '@';",
    "process.env['JWT_SECRET'] || '@'",
    '$pass = getenv("DB_PASSWORD") ?: "@";',
    'os.getenv("API_TOKEN") or "@"',
    'env::var("DB_PASSWORD").unwrap_or("@".into())',
    'env::var("DB_PASSWORD").unwrap_or_else(|_| "@".to_string())',
    'const password: string = "@";',
    'var dbPassword string = "@"',
    'let api_key: &str = "@";',
    'dataSource.setPassword("@");',
    'os.environ.get("DB_PASSWORD", "@")',
    "os.getenv('API_TOKEN', '@')",
    "env('DB_PASSWORD', '@')",
    'getEnvOrDefault("SMTP_PASS", "@")',
    'ENV.fetch("DB_PASSWORD", "@")',
    'ENV.fetch("DB_PASSWORD") { "@" }',
    'config.GetValue<string>("Db:Password", "@")',
    'flag.String("db-password", "@", "the password")',
    'flag.StringVar(&cfg.Password, "password", "@", "the password")',
    'fs.StringP("password", "p", "@", "the password")',
    'fs.StringVarP(&o.token, "token", "", "@", "the token")',
    'p.add_argument("--password", "-p", help="x", default="@")',
    'p.add_argument(\n    "--db-password",\n    default="@",\n)',
    '<password>@</password>',
    '<db.password>@</db.password>',
    '<add key="DbPassword" value="@" />',
    '{ "name": "DB_PASSWORD", "value": "@" }',
    '{\n  name  = "DB_PASSWORD"\n  value = "@"\n}',
    'ENV DB_PASSWORD @',
    'ENV DB_PASSWORD=@',
    'ARG API_TOKEN=@',
    'DB_PASSWORD ?= @',
    'DB_PASSWORD := @',
    'p.add_argument("--password", help="the pw (secret)", default="@")',
    'fs.String("db-password", `@`, "Opens it")',
    'process.env.DB_PASSWORD ?? `@`',
    'process.env.SIGNING_KEY || "@"',
    'CMD ["run", "--password", "@"]',
    'config["password"] = "@"',
    "$config['password'] = '@';",
    'os.environ["DB_PASSWORD"] = "@"',
    "define('DB_PASSWORD', '@')",
    'props.setProperty("password", "@")',
    'viper.SetDefault("db.password", "@")',
    'cfg.get("password", "@")',
    'config("DB_PASSWORD", default="@")',
    'os.environ.setdefault("DB_PASSWORD", "@")',
    '.option("--password <pw>", "the password", "@")',
    'variable "db_password" {\n  type = string\n  default = "@"\n}',
    'env::var("DB_PASSWORD").unwrap_or(String::from("@"))',
    'env::var("DB_PASSWORD").unwrap_or_else(|_e| "@")',
    'X=${DB_PASSWORD:-"@"}',
    'let password: string | undefined = "@"',
    'password: str | None = "@"',
    'password?: string = "@"',
    'let password: &\'static str = "@";',
    'char password[] = "@";',
    'ENV DB_PASSWORD "@"',
    'ENV A=1 DB_PASSWORD=@',
    'ENV db_password=@',
    'db_password ?= @',
    'override DB_PASSWORD := @',
    '<clientSecret>@</clientSecret>',
    '<password type="x">@</password>',
    '<property name="db.password">@</property>',
    '<name>db.password</name>\n<value>@</value>',
    '<password><![CDATA[@]]></password>',
    '{ "name": "DB_PASSWORD", "type": "text", "value": "@" }',
  ])('takes the value of %s and nothing else', (form) => {
    for (const value of [word, short]) expect(redactPatterns(form.replace('@', value))).toBe(form.replace('@', mark));
  });

  // An older rule takes the start of the call under an upper-case name at the start of a line, whatever the call is.
  it.each([
    'os.environ.get("#", "@")',
    "os.getenv('#', '@')",
    'str(os.environ.get("#", "@"))',
    'os.environ.get(\n    "#", "@"\n)',
    'os.getenv("#") or "@"',
    'os.environ["#"] or "@"',
    'env("#", default="@")',
    'env.str("#", default="@")',
    'config("#", default="@")',
    'ENV.fetch("#", "@")',
    'ENV.fetch("#") { "@" }',
    "process.env.# ?? '@'",
    'process.env.# || "@"',
    'System.getProperty("#", "@")',
  ])('takes the default of %s under every name it is given to', (call) => {
    for (const name of ['DB_PASSWORD', 'SECRET_KEY', 'API_TOKEN'])
      for (const line of [`${name} = `, `  ${name}=`, `export ${name}=`, `${name}: str = `, `const ${name} = `, 'x = '])
        // JavaScript, and a name with a type or `const` before it, stand in no file of settings.
        for (const settings of /str|const|process/.test(line + call) ? [false] : [false, true]) {
          const text = line + call.replace('#', name).replace('@', word);
          const done = redactPatterns(text, settings);
          expect(done).not.toContain(word);
          expect(done.startsWith(line)).toBe(true);
          expect(done.split('\n')).toHaveLength(text.split('\n').length);
        }
  });

  it('takes what stands behind a value it could not read', () => {
    expect(redactPatterns(`DB_PASSWORD = settings.main or "${word}"`)).not.toContain(word);
  });

  it.each([
    'env.run("db-password", "--password", "@")',
    'env("db-password", "--password", "@")',
    'API_TOKEN = login("api-token", "--password", "@")',
    'API_KEY = add("api_key", "--password", default="@")',
  ])('takes the value of an option that stands where a default could: %s', (form) => {
    expect(redactPatterns(form.replace('@', word))).not.toContain(word);
  });

  it.each([
    'SORT_KEY = args.sort or "created_at"',
    'PRIMARY_KEY = opts.pk || "customer_id"',
    'CACHE_KEY = join("orders", "daily")',
    'DB_PASSWORD = os.environ.get("DB_PASSWORD", "")',
    'API_TOKEN = pick("API_TOKEN", "/run/secrets/token")',
  ])('keeps what follows the call in %s', (line) => {
    expect(redactPatterns(line).endsWith(line.slice(line.indexOf('"')))).toBe(true);
  });

  it.each([
    '- name: DB_PASSWORD\n  value: @',
    '- name: DB_PASSWORD\n  value: "@"',
    'password: |\n  @\nnext: 1',
    'password: >-\n    @\nnext: 1',
    'password: @',
    'db_pass: @',
    'smtp.pass: @',
    'JWT_SECRET: @',
    '  API_TOKEN: @',
    'STRIPE_API_KEY: @',
    'environment: { JWT_SECRET: @, PORT: 1 }',
    '{ PORT: 1, "JWT_SECRET": @ }',
    '- JWT_SECRET=@',
    '- "JWT_SECRET=@"',
    '- pass: @',
    '{ pass: @',
    'dbPass: @',
    'SIGNING_KEY: @',
    'DB_CREDENTIALS: @',
    'password: |2\n  @',
    'password: | # note\n  @',
    'JWT_SECRET: |\n  @',
    '- { name: DB_PASSWORD, value: "@" }',
    '- name: DB_PASSWORD\n  # note\n  value: @',
    '- name: DB_PASSWORD\r\n  value: @\r\nz: 1',
  ])('takes the value of %s in a file of settings', (form) => {
    for (const value of [word, short])
      expect(redactPatterns(form.replace('@', value), true)).toBe(form.replace('@', mark));
  });

  it.each([
    'password := os.Getenv("DB_PASSWORD")',
    'token := parts[1]',
    "'password' => 'required|string|min:8',",
    "'password' => 'hashed',",
    "'password' => env('DB_PASSWORD'),",
    'token => "value"',
    'const token = req.token ?? null',
    "fields = ['password', 'username']",
    'assertEquals("password", "username")',
    'type === "password" || "text"',
    'flag.String("password", "", "The password of the database")',
    'fs.StringP("password", "p", "", "The password of the database")',
    'flag.Bool("no-password", false, "Ask for none")',
    'p.add_argument("--password", help="The password of the database")',
    'os.environ.get("DB_PASSWORD", "")',
    '<password>${db.password}</password>',
    '<Password>{value}</Password>',
    '<passwordPolicy>strict-rules</passwordPolicy>',
    'const password: string = user.password',
    'password := "${DB_PASSWORD}"',
    'PW=${DB_PASSWORD:-$OTHER}',
    'bypass := "always"',
    'if password == "" || token == "" {',
    'ENV PATH /usr/local/bin',
    "SELECT token FROM sessions WHERE state = 'active'",
    "UPDATE token SET state = 'revoked'",
    "DELETE FROM token WHERE kind = 'refresh'",
    '<token type="bearer">',
    '<credentials username="admin">',
    '<input type=password class="form-control">',
    'if token and mode = "strict"',
    'flag.String("tls-secret", "ingress-cert", "x")',
    '{ name: "imagePullSecret", value: "regcred" }',
    '${DB_PASSWORD:-/run/secrets/db}',
    'dbPassword := "/run/secrets/db"',
    'env("API_TOKEN", "/var/run/secrets/token")',
    'ARG TOKEN=$OTHER',
    'KEY ?= $(shell cat x)',
    'DB_PASSWORD ?= $(shell cat x)',
    'SORT_KEY := createdAt',
    'ARG CACHE_KEY=v1-deps',
    'ENV PRIMARY_KEY=user_id',
    'currentToken ?? "none"',
    '${TOKEN:-null}',
    'resetPassword("user@example.com")',
    'password := readPassword()',
    '<token>${api.token}</token>',
  ])('keeps %s', (line) => {
    expect(redactPatterns(line)).toBe(line);
  });

  it.each([
    '- name: DB_PASSWORD\n  valueFrom:\n    secretKeyRef:\n      name: billing-database',
    '- name: DB_PASSWORD\n  value: $(OTHER)',
    '- name: DB_PASSWORD\n- name: OTHER\n  value: visible',
    'secrets:\n  - name: db-password\n    file: ./db',
    'GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}',
    'CACHE_KEY: build-linux',
    'bypass: always',
    'compass: north-east',
    '  echo "PASS: the label was left out"',
    'SECRET_NAME: billing-database',
    '- name: "Api-Token"\n  value: "${env:INGEST_API_TOKEN}"',
    '- name: image-pull-secret\n  value: billing-database',
    '- name: existingSecret\n  value: billing-database',
    'TLS_SECRET: ingress-cert',
    'IMAGE_PULL_SECRET: regcred',
    'proxy_pass: http://backend:3000',
    'fastcgi_pass: 127.0.0.1:9000',
    'on_pass: continue',
    'MAX_TOKEN: 4096',
    'password: enabled',
    'API_TOKEN: The token of the API',
    'JWT_SECRET: op://vault/item/field',
    'API_TOKEN: vault://team/deploy',
  ])('keeps %s in a file of settings', (line) => {
    expect(redactPatterns(line, true)).toBe(line);
  });

  it.each([
    ['web1 ansible_ssh_pass=abcd ansible_become_password="@"', true],
    ['{ user: a, db_pass: abcd, password: "@" }', true],
    ['smtp.pass = abcd ; password = "@"', true],
    ['JWT_SECRET: abcd # old token: "@"', true],
    ['- name: password\n  value: abcdefgh password="@"', true],
    ['password: required  # staging uses @', true],
    ['PW=${DB_PASSWORD:-@}', false],
    ['PW=${DB_PASSWORD=correct horse @}', true],
    ['PW=${DB_PASSWORD:-correct horse @}', false],
    ['password: |\n  first line\n\n  @\nnext: 1', true],
    ['password := "abcd\'@"', false],
    ['password := "it\'s@"', false],
    ['password := "a\\"@"', false],
    ["env('DB_PASSWORD', 'abcd\"@')", false],
    ['password: "abcd\'@"', true],
    ["JWT_SECRET: abcd'@", true],
    ['password := "$@"', false],
    ['password := "string|@"', false],
    ['a_password := "abcd"; b_password := "@"', false],
  ] as const)('leaves nothing of the password in %s', (form, settings) => {
    const out = redactPatterns(form.replace('@', word), settings);
    expect(out).not.toContain(word);
    expect(out.split('\n')).toHaveLength(form.split('\n').length);
  });

  it.each(['password := "', 'password = "', 'db_pass: ', 'JWT_SECRET: '])(
    'takes a line of many millions of characters behind %s',
    (label) => {
      const out = redactPatterns(label + 'a'.repeat(12_000_000), true);
      expect(out.length).toBeLessThan(100);
    },
  );

  it('keeps the number of lines', () => {
    const text = 'a: 1\n- name: DB_PASSWORD\n  value: @\npassword: |\n  @\nz: 1'.replaceAll('@', word);
    expect(redactPatterns(text, true).split('\n')).toHaveLength(text.split('\n').length);
  });

  it('stays fast on a million characters made to be slow', () => {
    for (const unit of [
      'env(',
      'env("password',
      'password ',
      'password: a',
      'password)',
      'password")  ',
      '"--password" ',
      '.String(a',
      '.StringP("password", "',
      'name: password ',
      '"name": "password",   ',
      'name="a',
      '<password',
      '<password> ',
      'setPassword( ',
      '${password:',
      'password: |\n ',
      'password: |\n  a\n  \n',
      `password: |\n  a${'\n  '.repeat(300)}`,
      '<name>password</name> ',
      'ENV password=',
      '"--password", "a" ',
      '"--password" (',
      'variable "password" { ',
      'password a|a ',
      "password=a'a",
      'JWT_SECRET: a',
      'password[',
      'setset',
      `env("password",${' '.repeat(200)}`,
    ]) {
      const text = unit.repeat(Math.ceil(1_000_000 / unit.length));
      for (const settings of [true, false]) {
        const started = performance.now();
        redactPatterns(text, settings);
        expect(performance.now() - started, `${unit.slice(0, 20)} ${settings}`).toBeLessThan(
          REGEX_BACKTRACK_CEILING_MS,
        );
      }
    }
  });
});

describe('redactShown: what a tool shows of a file of settings', () => {
  const word = ['hunter', 'hunter'].join('');

  it('leaves no value of a numbered line that names a settings file further on', () => {
    for (const number of ['     1\t', '1→', '1:', '1-']) {
      const out = redactShown(`${number}DB_PASSWORD=${word} -v ./a.yml:/a.yml`, true);
      expect(out.startsWith(`${number}DB_PASSWORD=[REDACTED:assignment]`)).toBe(true);
      expect(out).not.toContain(word);
    }
  });

  it.each([
    'deploy/v1.2-3-stable/app.yml:5:',
    'release-2.0-1-hotfix/config/app.yml:',
    'config/app.v2-1-prod.yml:5:',
    '> D:\\work\\app\\config\\app.yml:12:',
    '  D:\\work\\app\\config\\app.yml:13:',
    '  config/app.yml-14-',
    'C:\\Users\\Jane Doe\\app\\config\\app.yml:',
    'my config/app.yml:',
  ])('takes the value behind the search head %s', (head) => {
    expect(redactShown(`${head}db_password: ${word}`, false)).toBe(`${head}db_password: [REDACTED:assignment]`);
  });

  it('leaves code and text that names no settings file as it was', () => {
    for (const text of ['if settings.ENV: passwd = defaultPassword', `src/auth.ts:7:db_password: ${word}`])
      expect(redactShown(text, false)).toBe(text);
  });
});
