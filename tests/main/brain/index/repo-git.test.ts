import { tempDir } from '../../../helpers/temp';
import { REAL_GIT_LIMIT } from '../../../helpers/real-git-limit';
import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isSecretFile } from '../../../../src/main/brain/index/path-policy';
import { globToRegExp, isBinary, listRepoFiles } from '../../../../src/main/brain/index/repo';
import { gitCommits, gitWorktrees } from '../../../../src/main/brain/index/git';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], {
    stdio: 'pipe',
  }).toString();

describe('listRepoFiles in a git project', { timeout: REAL_GIT_LIMIT }, () => {
  let root = '';
  beforeAll(() => {
    root = tempDir('repo-');
    const outside = tempDir('outside-');
    writeFileSync(join(outside, 'private.md'), 'outside the project');
    git(root, 'init', '-q');
    writeFileSync(join(root, '.gitignore'), 'ignored.txt\n');
    writeFileSync(join(root, 'tracked.js'), '# Tracked\n');
    writeFileSync(join(root, '.env'), 'X=1\n');
    git(root, 'add', '-f', '.gitignore', 'tracked.js', '.env');
    git(root, 'commit', '-q', '-m', 'first: add tracked files');
    writeFileSync(join(root, 'untracked.ts'), 'export const x = 1;\n');
    writeFileSync(join(root, 'ignored.txt'), 'nope');
    writeFileSync(join(root, 'big.log'), 'x'.repeat(9 * 1024 * 1024));
    symlinkSync(outside, join(root, 'linked'), 'junction');
  });

  it('lists tracked and new files, applies .gitignore, and never takes secret files, huge files or links out of the project', async () => {
    const { files, skipped } = await listRepoFiles(root);
    expect(files.map((f) => f.rel).sort()).toEqual(['.gitignore', 'tracked.js', 'untracked.ts']);
    expect(skipped).toMatchObject({ 'secret-file': 1, 'too-large': 1 });
  });

  it('names the files it leaves out for their size', async () => {
    const { tooLarge } = await listRepoFiles(root);
    expect(tooLarge).toEqual(['big.log']);
  });

  it('counts a separate repository inside the project instead of indexing it', async () => {
    const r = tempDir('repo-');
    git(r, 'init', '-q');
    writeFileSync(join(r, 'main.ts'), 'export {};\n');
    const inner = join(r, 'libs', 'lib');
    mkdirSync(inner, { recursive: true });
    git(inner, 'init', '-q');
    writeFileSync(join(inner, 'a.ts'), 'export {};\n');
    const { files, skipped } = await listRepoFiles(r);
    expect(files.map((f) => f.rel)).toEqual(['main.ts']);
    expect(skipped['nested-repo']).toBe(1);
  });

  it('skips a committed dependency folder, and a ! pattern re-includes a path; secrets stay out', async () => {
    const r = tempDir('repo-');
    git(r, 'init', '-q');
    for (const d of ['node_modules/pkg', 'vendor/ours', 'vendor/theirs']) mkdirSync(join(r, d), { recursive: true });
    writeFileSync(join(r, 'node_modules/pkg/index.js'), 'module.exports = 1;\n');
    writeFileSync(join(r, 'vendor/ours/a.go'), 'package ours\n');
    writeFileSync(join(r, 'vendor/theirs/b.go'), 'package theirs\n');
    writeFileSync(join(r, 'vendor/ours/.env'), 'X=1\n');
    writeFileSync(join(r, 'main.ts'), 'export {};\n');
    git(r, 'add', '-f', '.');
    git(r, 'commit', '-q', '-m', 'add');
    const plain = await listRepoFiles(r);
    expect(plain.files.map((f) => f.rel)).toEqual(['main.ts']);
    expect(plain.skipped.dependency).toBe(3);
    const re = await listRepoFiles(r, ['!vendor/ours/**', '!**/.env']);
    expect(re.files.map((f) => f.rel).sort()).toEqual(['main.ts', 'vendor/ours/a.go']);
    expect(re.skipped).toMatchObject({ dependency: 2, 'secret-file': 1 });
  });

  it('re-includes a committed dependency path with -linguist-vendored, but not documentation', async () => {
    const r = tempDir('repo-');
    git(r, 'init', '-q');
    for (const d of ['vendor/ours', 'vendor/theirs']) mkdirSync(join(r, d), { recursive: true });
    writeFileSync(join(r, '.gitattributes'), 'vendor/ours/** -linguist-vendored\nREADME.md -linguist-generated\n');
    writeFileSync(join(r, 'vendor/ours/x.js'), 'export {};\n');
    writeFileSync(join(r, 'vendor/theirs/y.js'), 'export {};\n');
    writeFileSync(join(r, 'README.md'), 'hi\n');
    const { files, skipped } = await listRepoFiles(r);
    expect(files.map((f) => f.rel).sort()).toEqual(['.gitattributes', 'vendor/ours/x.js']);
    expect(skipped).toMatchObject({ dependency: 1, documentation: 1 });
  });

  it('never re-includes documentation with a ! glob, and keeps a linker-script .map', async () => {
    const r = tempDir('repo-');
    git(r, 'init', '-q');
    mkdirSync(join(r, 'docs'), { recursive: true });
    writeFileSync(join(r, 'docs/a.md'), 'x');
    writeFileSync(join(r, 'src.exports.map'), 'V { global: f; };\n');
    writeFileSync(join(r, 'bundle.js.map'), '{}');
    const { files, skipped } = await listRepoFiles(r, ['!docs/**', '!*.md']);
    expect(files.map((f) => f.rel).sort()).toEqual(['src.exports.map']);
    expect(skipped).toMatchObject({ documentation: 1, minified: 1 });
  });

  it('marks files re-included by a ! glob', async () => {
    const r = tempDir('repo-');
    git(r, 'init', '-q');
    mkdirSync(join(r, 'dist'), { recursive: true });
    writeFileSync(join(r, 'dist/bundle.min.js'), 'x');
    const { files } = await listRepoFiles(r, ['!dist/**']);
    expect(files.map((f) => [f.rel, f.reincluded])).toEqual([['dist/bundle.min.js', true]]);
  });

  it('honours gitattributes marks', async () => {
    const r = tempDir('repo-');
    git(r, 'init', '-q');
    writeFileSync(join(r, '.gitattributes'), 'gen.ts linguist-generated\nlib.js linguist-vendored\n');
    writeFileSync(join(r, 'gen.ts'), 'export {};\n');
    writeFileSync(join(r, 'lib.js'), 'x\n');
    writeFileSync(join(r, 'main.ts'), 'export {};\n');
    const { files, skipped } = await listRepoFiles(r);
    expect(files.map((f) => f.rel).sort()).toEqual(['.gitattributes', 'main.ts']);
    expect(skipped).toMatchObject({ generated: 1, vendored: 1 });
  });

  it('honours user exclusion globs', async () => {
    const { files, skipped } = await listRepoFiles(root, ['**/*.ts']);
    expect(files.map((f) => f.rel)).not.toContain('untracked.ts');
    expect(skipped['excluded-by-you']).toBe(1);
  });

  it('reads commits newest first', async () => {
    const commits = await gitCommits(root);
    expect(commits[0].kind).toBe('commit');
    expect(commits[0].text).toContain('first: add tracked files');
  });

  it('splits a very long commit message into chunks that each name the commit', async () => {
    writeFileSync(join(root, 'long.ts'), 'x\n');
    git(root, 'add', 'long.ts');
    git(
      root,
      'commit',
      '-q',
      '-m',
      'long change',
      '-m',
      Array.from({ length: 400 }, (_, i) => `detail line ${i}`).join('\n'),
    );
    const docs = (await gitCommits(root)).filter((d) => d.text.includes('long change'));
    expect(docs.length).toBeGreaterThan(1);
    expect(docs.every((d) => d.text.length <= 2200 && d.text.startsWith('Commit '))).toBe(true);
  });

  it('indexes a commit whose subject is longer than a whole document, without losing the body', async () => {
    writeFileSync(join(root, 'wide.ts'), 'x\n');
    git(root, 'add', 'wide.ts');
    git(
      root,
      'commit',
      '-q',
      '-m',
      `${'subject-word '.repeat(400)}tail-of-subject`,
      '-m',
      'body-marker line one\n\nbody-marker line two',
    );
    const docs = (await gitCommits(root)).filter((d) => d.text.includes('subject-word'));
    expect(docs.length).toBeGreaterThan(0);
    expect(docs.every((d) => d.text.length <= 2200 && d.text.startsWith('Commit '))).toBe(true);
    const all = docs.map((d) => d.text).join('\n');
    expect(all).toContain('body-marker line one');
    expect(all).toContain('body-marker line two');
    expect(all).toContain('tail-of-subject');
  });

  it('lists the other worktrees of the repo', async () => {
    const wt = join(tempDir('wt-'), 'feature');
    git(root, 'worktree', 'add', '-q', wt);
    // CI's TEMP is an 8.3 short path and git may print the long one: compare real paths.
    const norm = (p: string) => realpathSync.native(p).toLowerCase();
    expect((await gitWorktrees(root)).map(norm)).toContain(norm(wt));
  });
});

describe('listRepoFiles safety', { timeout: REAL_GIT_LIMIT }, () => {
  it('never runs commands named in the repo’s own git config', async () => {
    const root = tempDir('fsm-');
    git(root, 'init', '-q');
    writeFileSync(join(root, 'a.ts'), 'a\n');
    git(root, 'add', 'a.ts');
    git(root, 'commit', '-q', '-m', 'init');
    git(root, 'config', 'core.fsmonitor', 'touch fsmonitor-ran; echo');
    await listRepoFiles(root);
    await gitCommits(root);
    expect(existsSync(join(root, 'fsmonitor-ran'))).toBe(false);
  });

  it('skips a link whose target is a secret file', async (ctx) => {
    const root = tempDir('link-');
    writeFileSync(join(root, '.env'), 'X=1\n');
    try {
      symlinkSync(join(root, '.env'), join(root, 'notes.ts'), 'file');
    } catch {
      ctx.skip(); // file links need Developer Mode or admin on Windows
    }
    const { files, skipped } = await listRepoFiles(root);
    expect(files).toEqual([]);
    expect(skipped['secret-file']).toBe(2);
  });

  it('skips a link whose target the user excluded, or the path rules skip', async (ctx) => {
    const root = tempDir('link-');
    mkdirSync(join(root, 'private'));
    mkdirSync(join(root, 'docs'));
    writeFileSync(join(root, 'private', 'data.ts'), 'export const hidden = 1;\n');
    writeFileSync(join(root, 'docs', 'guide.md'), '# guide\n');
    writeFileSync(join(root, 'keep.ts'), 'export {};\n');
    try {
      symlinkSync(join(root, 'private', 'data.ts'), join(root, 'innocent.ts'), 'file');
      symlinkSync(join(root, 'docs', 'guide.md'), join(root, 'guide.ts'), 'file');
    } catch {
      ctx.skip(); // file links need Developer Mode or admin on Windows
    }
    const { files, skipped } = await listRepoFiles(root, ['private']);
    expect(files.map((f) => f.rel)).toEqual(['keep.ts']);
    expect(skipped['excluded-by-you']).toBe(2); // the file itself and the link to it
    expect(skipped.documentation).toBe(2); // the guide itself and the link to it
  });

  it('skips a link whose target git does not list, even when its name is not secret-like', async (ctx) => {
    const root = tempDir('link-');
    git(root, 'init', '-q');
    writeFileSync(join(root, '.gitignore'), 'scratch.txt\n');
    writeFileSync(join(root, 'scratch.txt'), 'local only\n');
    writeFileSync(join(root, 'keep.ts'), 'export {};\n');
    try {
      symlinkSync(join(root, 'scratch.txt'), join(root, 'view.ts'), 'file');
      symlinkSync(join(root, '.git', 'config'), join(root, 'cfg.ts'), 'file');
    } catch {
      ctx.skip(); // file links need Developer Mode or admin on Windows
    }
    const { files, skipped } = await listRepoFiles(root);
    expect(files.map((f) => f.rel).sort()).toEqual(['.gitignore', 'keep.ts']);
    expect(skipped['link-target-unlisted']).toBe(2);
  });

  it('does not fall back to walking a folder that is a git repo when git cannot read it', async () => {
    const root = tempDir('nogit-');
    git(root, 'init', '-q');
    writeFileSync(join(root, '.gitignore'), 'private-notes/\n');
    mkdirSync(join(root, 'private-notes'));
    writeFileSync(join(root, 'private-notes', 'client-b.ts'), 'ignored by git\n');
    const path = process.env.PATH;
    process.env.PATH = tempDir('empty-path-'); // no git on PATH
    try {
      const listing = await listRepoFiles(root);
      expect(listing.files).toEqual([]);
      expect(listing.problem).toMatch(/git could not read/);
    } finally {
      process.env.PATH = path;
    }
  });

  it('excludes whole folders named by the user, with or without a trailing slash', async () => {
    const root = tempDir('excl-');
    mkdirSync(join(root, 'private', 'deep'), { recursive: true });
    writeFileSync(join(root, 'private', 'deep', 'notes.ts'), 'x\n');
    writeFileSync(join(root, 'keep.ts'), 'x\n');
    for (const glob of ['private', 'private/']) {
      expect(
        (await listRepoFiles(root, [glob])).files.map((f) => f.rel),
        glob,
      ).toEqual(['keep.ts']);
    }
  });

  it('treats a file whose name says that it holds passwords as secret', () => {
    for (const rel of [
      'deploy/prod.env',
      '.envrc',
      'web/.htpasswd',
      'passwords.txt',
      'password.txt',
      'password',
      'notes/passwd',
      'db-credentials.yaml',
      'credentials_prod.ini',
      'admin credentials.docx',
      'docs/credentials.md',
      'docs/logins.md',
      'export/Logins.csv',
      'api-keys.txt',
      'apikeys.json',
      'conf/api_keys.properties',
      'values-secrets.yaml',
      '.secrets',
    ]) {
      expect(isSecretFile(rel), rel).toBe(true);
    }
    for (const rel of [
      'pkg/credentials.go',
      'src/passwords.service.ts',
      'app/password_reset.py',
      'db/passwords.sql',
      'charts/x/templates/secret.yaml',
      'docs/password-policy.md',
      'docs/passwordless.md',
      'docs/mycredentials.md',
      'login.md',
      'src/logins/form.tsx',
      'secrets/README.md',
      'src/environment.ts',
      'api-keys-guide/intro.md',
    ]) {
      expect(isSecretFile(rel), rel).toBe(false);
    }
  });

  it('takes a name that begins or ends with a word for passwords, and secrets alone or with one other word', () => {
    for (const rel of [
      'prod-db-credentials.yaml',
      'my-app-api-keys.csv',
      'credentials-eu-west-prod.yaml',
      'db-secrets.yaml',
      'secrets backup.csv',
      '.credentials',
      '.passwd-s3fs',
      '.credentials-prod.yaml',
      '.api-keys.local.json',
    ]) {
      expect(isSecretFile(rel), rel).toBe(true);
    }
    for (const rel of ['docs/image-pull-secrets.md', 'k8s/feat-ta-allow-insecure-auth-secrets.yaml']) {
      expect(isSecretFile(rel), rel).toBe(false);
    }
  });

  it('treats the files that name credentials in the list Continue publishes as secret', () => {
    for (const rel of [
      'deploy/prod.env.local',
      'config.env.php',
      'certs/client.truststore',
      'deploy.ppk',
      'dump.gpg',
      'db.secret',
      'my.secrets',
      'api.token',
      'auth.json',
      '.gcp/key.json',
      '.azure/profile',
      '.gpg/ring',
      '.secrets/a.txt',
    ]) {
      expect(isSecretFile(rel), rel).toBe(true);
    }
    // Its wide entries stay in: a question about the project may need them.
    for (const rel of ['config.json', 'settings.json', 'keys/readme.md', 'certs/ca.crt', 'private/a.ts', 'env/a.ts']) {
      expect(isSecretFile(rel), rel).toBe(false);
    }
  });

  it('treats common credential files and folders as secrets', () => {
    for (const rel of [
      '.ssh/id_ecdsa',
      'deploy/id_dsa',
      'infra/prod.tfvars',
      '.pgpass',
      '.dockercfg',
      '.docker/config.json',
      '.aws/credentials',
      '.kube/config',
      'keys/.gnupg/pubring.kbx',
    ]) {
      expect(isSecretFile(rel), rel).toBe(true);
    }
    for (const rel of [
      'config/secrets.yml',
      'secrets.json',
      'secrets.production.yml',
      'secrets.yml.bak',
      'secrets.local.json',
      'secrets.dec',
      'app/secrets.py',
      'secrets.php',
      'infra/terraform.tfstate',
      'terraform.tfstate.backup',
      'api/local.settings.json',
    ]) {
      expect(isSecretFile(rel), rel).toBe(true);
    }
    // Source code about secrets is code, not a secret file.
    for (const rel of [
      'src/config.ts',
      'README.md',
      'src/main/services/config/secrets.ts',
      'tests/main/services/config/secrets.test.ts',
    ]) {
      expect(isSecretFile(rel), rel).toBe(false);
    }
  });
});

describe('listRepoFiles in a folder without git', () => {
  it('walks the folder and skips dependency and build folders', async () => {
    const root = tempDir('plain-');
    mkdirSync(join(root, 'src'));
    mkdirSync(join(root, 'node_modules', 'x'), { recursive: true });
    writeFileSync(join(root, 'src', 'a.ts'), 'export {};\n');
    writeFileSync(join(root, 'node_modules', 'x', 'i.js'), '');
    const { files } = await listRepoFiles(root);
    expect(files.map((f) => f.rel)).toEqual(['src/a.ts']);
    expect(await gitCommits(root)).toEqual([]);
    expect(await gitWorktrees(root)).toEqual([]);
  });

  it('leaves out a separate git repository inside the folder', async () => {
    const root = tempDir('plain-');
    mkdirSync(join(root, 'lib', '.git'), { recursive: true });
    writeFileSync(join(root, 'lib', 'a.ts'), 'export {};\n');
    writeFileSync(join(root, 'main.ts'), 'export {};\n');
    const { files, skipped } = await listRepoFiles(root);
    expect(files.map((f) => f.rel)).toEqual(['main.ts']);
    expect(skipped['nested-repo']).toBe(1);
  });
});

describe('isBinary / globToRegExp', () => {
  it('treats files with NUL bytes (binary, UTF-16) as binary', () => {
    expect(isBinary(Buffer.from('hello', 'utf16le'))).toBe(true);
    expect(isBinary(Buffer.from('hello'))).toBe(false);
  });

  it('matches globs the way people write them', () => {
    expect(globToRegExp('**/*.ts').test('src/a.ts')).toBe(true);
    expect(globToRegExp('**/*.ts').test('a.ts')).toBe(true);
    expect(globToRegExp('docs/*.md').test('docs/x/y.md')).toBe(false);
  });
});

describe('listRepoFiles when files git tracks are missing from the folder', { timeout: REAL_GIT_LIMIT }, () => {
  const makeRepo = (): string => {
    const r = tempDir('repo-');
    git(r, 'init', '-q');
    for (const f of ['a.ts', 'b.ts', 'c.ts']) writeFileSync(join(r, f), `export const x = '${f}';\n`);
    git(r, 'add', '.');
    git(r, 'commit', '-q', '-m', 'three files');
    return r;
  };

  it('counts tracked files that are not on disk apart from files it could not read', async () => {
    const r = makeRepo();
    rmSync(join(r, 'b.ts'));
    rmSync(join(r, 'c.ts'));
    const { files, skipped, skippedExamples } = await listRepoFiles(r);
    expect(files.map((f) => f.rel)).toEqual(['a.ts']);
    expect(skipped['missing-on-disk']).toBe(2);
    expect(skipped.unreadable).toBeUndefined();
    expect(skippedExamples['missing-on-disk']).toEqual(['b.ts', 'c.ts']);
  });

  it('counts none when every tracked file is there, and a new file is not a missing one', async () => {
    const r = makeRepo();
    writeFileSync(join(r, 'new.ts'), 'export {};\n');
    const { files, skipped } = await listRepoFiles(r);
    expect(files).toHaveLength(4);
    expect(skipped['missing-on-disk']).toBeUndefined();
  });

  it('is not triggered in a folder that is not a git repository', async () => {
    const r = tempDir('plain-');
    writeFileSync(join(r, 'a.ts'), 'export {};\n');
    const { files, skipped } = await listRepoFiles(r);
    expect(files).toHaveLength(1);
    expect(skipped['missing-on-disk']).toBeUndefined();
  });
});

describe('listRepoFiles: a folder named like build output', { timeout: REAL_GIT_LIMIT }, () => {
  const repo = (files: Record<string, string>, ignore = ''): string => {
    const r = tempDir('repo-');
    git(r, 'init', '-q');
    if (ignore) writeFileSync(join(r, '.gitignore'), ignore);
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(join(r, rel, '..'), { recursive: true });
      writeFileSync(join(r, rel), text);
    }
    git(r, 'add', '-f', '-A');
    return r;
  };

  it('is source in a Go project: target/ with no Cargo or Maven manifest beside it is indexed', async () => {
    const r = repo({
      'go.mod': 'module m\n',
      'internal/target/target.go': 'package target\n',
      'main.go': 'package main\n',
    });
    const { files, skipped } = await listRepoFiles(r);
    expect(files.map((f) => f.rel).sort()).toEqual(['go.mod', 'internal/target/target.go', 'main.go']);
    expect(skipped['build-output']).toBeUndefined();
  });

  it('is output beside a Cargo.toml, a pom.xml or a package.json', async () => {
    const r = repo({
      'Cargo.toml': '[package]\n',
      'src/lib.rs': 'fn a() {}\n',
      'target/debug/x.rs': 'fn b() {}\n',
      'web/package.json': '{}',
      'web/dist/app.js': 'x',
      'jvm/pom.xml': '<p/>',
      'jvm/target/A.java': 'class A {}',
    });
    const { files, skipped } = await listRepoFiles(r);
    expect(files.map((f) => f.rel).sort()).toEqual(['Cargo.toml', 'jvm/pom.xml', 'src/lib.rs', 'web/package.json']);
    expect(skipped['build-output']).toBe(3);
  });

  it('is source when git tracks it, even if the project ignore rules name the folder and no manifest is beside it', async () => {
    const r = repo({ 'main.go': 'package main\n', 'dist/gen.go': 'package dist\n' }, 'dist/\n');
    const { files } = await listRepoFiles(r);
    expect(files.map((f) => f.rel).sort()).toEqual(['.gitignore', 'dist/gen.go', 'main.go']);
  });

  it('in a folder that is not a git repo follows the same rule', async () => {
    const r = tempDir('plain-');
    for (const [rel, text] of Object.entries({
      'go.mod': 'module m\n',
      'internal/target/t.go': 'package target\n',
      'rs/Cargo.toml': '[p]\n',
      'rs/target/x.rs': 'fn a() {}\n',
      'rs/src/l.rs': 'fn b() {}\n',
      'node_modules/p/i.js': 'x',
    })) {
      mkdirSync(join(r, rel, '..'), { recursive: true });
      writeFileSync(join(r, rel), text);
    }
    const { files } = await listRepoFiles(r);
    expect(files.map((f) => f.rel).sort()).toEqual(['go.mod', 'internal/target/t.go', 'rs/Cargo.toml', 'rs/src/l.rs']);
  });
});
