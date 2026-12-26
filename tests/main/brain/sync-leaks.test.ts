import { tempDir } from '../../helpers/temp';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { WHOLE_READ_MAX } from '../../../src/main/brain/index/file-policy';
import { runGit } from '../../../src/main/brain/index/git';
import { syncProject as syncWithGit, type SyncOptions } from '../../../src/main/brain/sync-project';
import { fakeGit } from '../../helpers/fake-git';
import { REAL_GIT_LIMIT } from '../../helpers/real-git-limit';
import { createFixtureProject } from '../../helpers/fixture-project';
import { SECRET_SHAPES } from '../../helpers/secret-shapes';

// Only the commit-path test is about git and takes the real one; the others get a runner that starts none and the folder is walked.
const syncProject = (o: SyncOptions) => syncWithGit({ git: fakeGit(), ...o });

// Credential-shaped values are built from pieces here and in secret-shapes.ts; none is written as one literal.
const generic = ['Zq8W', 'k3Lp9XvT2mNb', '5RyH7dFc1AeJ4uGs'].join('');
// A SendGrid-shaped key whose two parts contain underscores (the extractor strips underscores from names).
const sgUnder = ['SG.', 'Kq_Lr9Ms8Nt7Ou6Pv5Qw4R', '.', 'Ab_Cd1Ef2Gh3Ij4Kl5Mn6Op7Qr8St9Uv0Wx1Yz2ABcD'].join('');
const pkHeader = ['-----BEGIN RSA ', 'PRIVATE KEY-----'].join('');
const pkLines = [
  ['MIIEowIBAAKCAQEA', '7vQ2xK9mPzL4nR8t', 'YwH3jC6bF1dS5gA0', 'eU9iO2lZ7kXq4VcN'],
  ['bM8pT3rJ6yD1wG5h', 'Fa9sE2uK7nQ4zL0x', 'CvB3mR8tYj6HdP1o', 'Ig5AeW2kU9fS7lZq'],
  ['XnV4cM0bT8rJ3yDw', 'G6hFa1sE5uK9nQ2z', 'L7xCvB4mR0tYj8Hd', 'P3oIg6AeW1kU5fS9'],
].map((p) => p.join(''));

/** The part of each secret that a stored fragment would give away (the shared prefix is not secret). */
const BODIES: Record<string, string> = {
  slackWebhook: SECRET_SHAPES.slackWebhook.slice('https://hooks.slack.com/services/'.length),
  slackToken: SECRET_SHAPES.slackToken.slice('xoxb-'.length),
  npmToken: SECRET_SHAPES.npmToken.slice('npm_'.length),
  sendgridKey: SECRET_SHAPES.sendgridKey.slice('SG.'.length),
  sgUnder: sgUnder.slice('SG.'.length),
  generic,
  pk0: pkLines[0],
  pk1: pkLines[1],
  pk2: pkLines[2],
};

const forms = (s: string): string[] => [s.toLowerCase(), s.toLowerCase().replace(/_/g, '')];
const windowsOf = (body: string, n = 12): string[] =>
  forms(body).flatMap((f) => Array.from({ length: Math.max(0, f.length - n + 1) }, (_, i) => f.slice(i, i + n)));

/** Every string value of every table, shadow tables of the full-text indexes included. */
function dumpAll(dbPath: string): string {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const out: string[] = [];
    for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]) {
      for (const row of db.prepare(`SELECT * FROM "${t.name}"`).all() as Record<string, unknown>[]) {
        for (const v of Object.values(row)) {
          if (typeof v === 'string') out.push(v);
          else if (v instanceof Uint8Array) out.push(Buffer.from(v).toString('latin1'));
        }
      }
    }
    return out.join('\n');
  } finally {
    db.close();
  }
}

function expectNoFragments(dump: string): void {
  const hay = forms(dump);
  for (const [name, body] of Object.entries(BODIES)) {
    // A window that also occurs in another secret's body (the alphabet runs) says nothing about which one leaked.
    const others = Object.entries(BODIES)
      .filter(([n]) => n !== name)
      .flatMap(([, b]) => forms(b));
    for (const w of windowsOf(body).filter((x) => !others.some((o) => o.includes(x))))
      for (const h of hay) expect(h.includes(w), `${name}: ${w}`).toBe(false);
  }
}

const put = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

describe('no secret fragment reaches any table', () => {
  it('after redaction of headings, names, specs, comments, paths and underscored tokens', async () => {
    const fx = createFixtureProject(tempDir('leak-'));
    try {
      const { slackWebhook, slackToken, npmToken, sendgridKey } = SECRET_SHAPES;
      put(
        join(fx.project, 'README.md'),
        [
          '# Setup',
          `## Npm ${npmToken}`,
          `## Under ${sgUnder}`,
          `## ${'h'.repeat(60)} ${sendgridKey}`,
          `## Webhook ${slackWebhook}`,
          `## Bot ${slackToken}`,
          `## _${slackToken}_`,
          `## Key ${generic.length} ${'k'.repeat(3)} apiKey = "${generic}"`,
          '',
        ].join('\n'),
      );
      put(
        join(fx.project, 'src', 'leak.ts'),
        [
          `import mail from "${sendgridKey}";`,
          `import hook from "${slackWebhook}";`,
          `export const ${npmToken} = 1;`,
          `export function ${'c'.repeat(95)}_${npmToken}() {}`,
          `export function ${'d'.repeat(40)}_${sgUnder}() {}`,
          `const apiKey = "${generic}";`,
          `/*\n${pkHeader}\n${pkLines.join('\n')}\n-----END RSA PRIVATE KEY-----\n*/`,
          'export function afterTheKey() { return 1; }',
          '',
        ].join('\n'),
      );
      put(join(fx.project, 'src', npmToken, 'inner.ts'), 'export const innerOk = 1;\n');
      put(join(fx.project, 'docs', `${slackToken}.md`), '# Inner\n');
      const db = join(fx.base, 'i.db');
      const coverage = await syncProject({ projectDir: fx.project, dbPath: db, claudeDir: fx.claudeDir });
      expect(coverage.repo.skipped['secret-path']).toBe(2);
      expectNoFragments(dumpAll(db));
    } finally {
      rmSync(fx.base, { recursive: true, force: true });
    }
  });

  it(
    'stores no credential from a commit path, and drops a credential path from a deleting commit',
    async () => {
      const fx = createFixtureProject(tempDir('leak-commits-'));
      try {
        const { slackToken, npmToken } = SECRET_SHAPES;
        const git = (...args: string[]): void =>
          void execFileSync('git', ['-C', fx.project, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
            stdio: 'pipe',
          });
        git('init', '-q');
        put(join(fx.project, 'src', npmToken, 'inner.ts'), 'export const innerOk = 1;\n');
        put(join(fx.project, 'docs', `${slackToken}.md`), '# Inner\n');
        git('add', '-A');
        git('commit', '-q', '-m', 'add files');
        rmSync(join(fx.project, 'docs', `${slackToken}.md`));
        git('add', '-A');
        git('commit', '-q', '-m', 'drop a file');
        const db = join(fx.base, 'i.db');
        await syncProject({ git: runGit, projectDir: fx.project, dbPath: db, claudeDir: fx.claudeDir });
        expectNoFragments(dumpAll(db));
      } finally {
        rmSync(fx.base, { recursive: true, force: true });
      }
    },
    REAL_GIT_LIMIT,
  );

  it('keeps line numbers exact when a redacted span crosses lines', async () => {
    const fx = createFixtureProject(tempDir('leak-lines-'));
    try {
      put(
        join(fx.project, 'src', 'pk.ts'),
        `${pkHeader}\n${pkLines.join('\n')}\n-----END RSA PRIVATE KEY-----\nexport function afterTheKey() { return 1; }\n`,
      );
      const db = join(fx.base, 'i.db');
      await syncProject({ projectDir: fx.project, dbPath: db, claudeDir: fx.claudeDir });
      const d = new DatabaseSync(db, { readOnly: true });
      try {
        const row = d
          .prepare(
            "SELECT s.start_line AS l FROM symbols s JOIN file_index f ON f.id = s.file_id WHERE f.rel = 'src/pk.ts' AND s.name = 'afterTheKey'",
          )
          .get() as { l: number } | undefined;
        expect(row?.l).toBe(6);
      } finally {
        d.close();
      }
    } finally {
      rmSync(fx.base, { recursive: true, force: true });
    }
  });
});

describe('no secret reaches a piece', () => {
  it('in code or settings, wherever a piece ends', async () => {
    const fx = createFixtureProject(tempDir('leak-pieces-'));
    try {
      const { slackToken, npmToken } = SECRET_SHAPES;
      const block = [pkHeader, ...pkLines, '-----END RSA PRIVATE KEY-----'];
      // The key and the tokens start one line further down in each file, so some file has them across the end of a piece.
      for (let shift = 0; shift < 14; shift++) {
        const filler = (line: (i: number) => string): string[] => Array.from({ length: 12 + shift }, (_, i) => line(i));
        put(
          join(fx.project, 'src', `cut${shift}.ts`),
          [
            ...filler((i) => `export const filler${i} = 'some ordinary words to make the piece longer';`),
            '/*',
            ...block,
            '*/',
            `const a = "${slackToken}";`,
            `const apiKey = "${generic}";`,
            '',
          ].join('\n'),
        );
        put(
          join(fx.project, 'config', `cut${shift}.yaml`),
          [
            ...filler((i) => `setting${i}: some ordinary words to make the piece longer`),
            'key: |',
            ...block.map((l) => `  ${l}`),
            `npm: ${npmToken}`,
            `password: ${generic}`,
            '',
          ].join('\n'),
        );
      }
      const db = join(fx.base, 'i.db');
      await syncProject({ projectDir: fx.project, dbPath: db, claudeDir: fx.claudeDir });
      const d = new DatabaseSync(db, { readOnly: true });
      try {
        const kinds = d.prepare('SELECT DISTINCT kind FROM pieces ORDER BY kind').all() as Array<{ kind: string }>;
        expect(kinds.map((k) => k.kind)).toEqual(expect.arrayContaining(['code', 'config']));
      } finally {
        d.close();
      }
      expectNoFragments(dumpAll(db));
    } finally {
      rmSync(fx.base, { recursive: true, force: true });
    }
  });
});

describe('large code files are read in redacted windows', () => {
  it('stores no secret fragment from a file just over the whole-read limit, which is read in windows, and covers every line', async () => {
    const fx = createFixtureProject(tempDir('leak-big-'));
    try {
      const { slackWebhook, slackToken, npmToken, sendgridKey } = SECRET_SHAPES;
      const planted = [
        `const a = "${slackWebhook}";`,
        `const b = "${slackToken}";`,
        `const c = "${npmToken}";`,
        `const d = "${sendgridKey}";`,
        `const apiKey = "${generic}";`,
      ];
      const lines: string[] = [];
      let bytes = 0;
      let n = 0;
      while (bytes <= WHOLE_READ_MAX + 64 * 1024) {
        // One planted secret about every 100 KiB; the multi-line key sits at the third.
        const l =
          bytes > (n + 1) * 100 * 1024
            ? n % 7 === 2
              ? [pkHeader, ...pkLines, '-----END RSA PRIVATE KEY-----']
              : [planted[n % planted.length]]
            : [`export const filler${lines.length} = ${lines.length}; // ${'z'.repeat(200)}`];
        if (l.length > 1 || l[0].startsWith('const')) n++;
        for (const x of l) {
          lines.push(x);
          bytes += x.length + 1;
        }
      }
      expect(bytes, 'over the whole-read limit, so the windowed reader is the one used').toBeGreaterThan(
        WHOLE_READ_MAX,
      );
      expect(n).toBeGreaterThan(8);
      const total = lines.length;
      put(join(fx.project, 'src', 'big.ts'), `${lines.join('\n')}\n`);
      const db = join(fx.base, 'i.db');
      const coverage = await syncProject({ projectDir: fx.project, dbPath: db, claudeDir: fx.claudeDir });
      expect(coverage.repo.skipped['too-large']).toBeUndefined();
      expectNoFragments(dumpAll(db));
      const s = new DatabaseSync(db, { readOnly: true });
      try {
        // A file read in windows has no pieces.
        const n = s
          .prepare(
            "SELECT COUNT(*) AS n FROM pieces p JOIN file_index f ON f.id = p.file_id WHERE f.rel = 'src/big.ts'",
          )
          .get() as { n: number };
        expect(Number(n.n)).toBe(0);
      } finally {
        s.close();
      }
      const d = new DatabaseSync(db, { readOnly: true });
      try {
        const ranges = (
          d.prepare("SELECT locator FROM docs WHERE kind = 'code' AND source LIKE '%big.ts'").all() as {
            locator: string;
          }[]
        )
          .map((r) => /^L(\d+)-(\d+)$/.exec(r.locator)!.slice(1).map(Number))
          .sort((x, y) => x[0] - y[0]);
        expect(ranges[0][0]).toBe(1);
        expect(ranges[ranges.length - 1][1]).toBe(total);
        for (let i = 1; i < ranges.length; i++)
          expect(ranges[i][0], `gap before ${ranges[i][0]}`).toBe(ranges[i - 1][1] + 1);
        const row = d.prepare("SELECT lines, method FROM file_index WHERE rel = 'src/big.ts'").get() as {
          lines: number;
          method: string;
        };
        expect(row).toEqual({ lines: total, method: 'none' });
      } finally {
        d.close();
      }
    } finally {
      rmSync(fx.base, { recursive: true, force: true });
    }
  }, 30_000); // genuine work: the windowed reader starts above WHOLE_READ_MAX (1 MiB), so this is the smallest file that reaches it; secretlint reads it twice, 2.3 s on a quiet machine, over 5 s under the whole suite
});
