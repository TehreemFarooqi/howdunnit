import { tempDir } from '../../../helpers/temp';
import { rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { redactTexts } from '../../../../src/main/brain/index/redact';
import { lineHasher, redactedTextHash, Store } from '../../../../src/main/brain/index/store';
import { syncProject as syncWithGit, type SyncOptions } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import { readWindows } from '../../../../src/main/brain/index/window-reader';
import { createFixtureProject } from '../../../helpers/fixture-project';
import { SECRET_SHAPES } from '../../../helpers/secret-shapes';
import { rawSql } from '../../../helpers/raw-sql';

// None of these tests is about git: the sync gets a runner that starts none, and the folder is walked.
const syncProject = (o: SyncOptions) => syncWithGit({ git: fakeGit(), ...o });

const made: string[] = [];
const fixture = (): ReturnType<typeof createFixtureProject> & { db: string; sync: () => Promise<void> } => {
  const dir = tempDir('fc-');
  made.push(dir);
  const fx = createFixtureProject(dir);
  const db = join(dir, 'i.db');
  return {
    ...fx,
    db,
    sync: async () => void (await syncProject({ projectDir: fx.project, dbPath: db, claudeDir: fx.claudeDir })),
  };
};
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Runs `fn` on a short-lived handle, so a later sync can write. */
const withStore = <T>(db: string, fn: (s: Store) => T): T => {
  const s = new Store(db);
  try {
    return fn(s);
  } finally {
    s.close();
  }
};
const changes = (db: string): Record<string, string> =>
  Object.fromEntries(withStore(db, (s) => s.files.pendingChanges()).map((c) => [c.rel, c.change]));

describe('the file change log', () => {
  it('records every indexed file as added on the first sync and marks the batch as the initial one', async () => {
    const fx = fixture();
    await fx.sync();
    withStore(fx.db, (s) => {
      const rels = s.fileTable.fileIndexRows().map((r) => r.rel);
      expect(rels.length).toBeGreaterThan(0);
      expect(
        s.files
          .pendingChanges()
          .map((c) => c.rel)
          .sort(),
      ).toEqual([...rels].sort());
      expect(s.files.pendingChanges().every((c) => c.change === 'added')).toBe(true);
      expect(s.meta.get('changes-baseline')).toBe('initial');
      expect(s.files.fileHash('src/queue.ts')).toMatch(/^[0-9a-f]{40}$/);
      expect(s.files.fileHash('src/missing.ts')).toBeNull();
    });
  });

  it('records nothing for a touch, and changed for an edit', async () => {
    const fx = fixture();
    await fx.sync();
    withStore(fx.db, (s) => s.files.clearChanges(s.files.pendingChanges().map((c) => c.rel)));
    const a = join(fx.project, 'src', 'queue.ts');
    const later = new Date(Date.now() + 60_000);
    utimesSync(a, later, later);
    await fx.sync();
    expect(changes(fx.db)).toEqual({});

    const before = withStore(fx.db, (s) => s.files.fileHash('src/queue.ts'));
    writeFileSync(a, '// rewritten\nexport const x = 1;\n');
    await fx.sync();
    expect(changes(fx.db)).toEqual({ 'src/queue.ts': 'changed' });
    expect(withStore(fx.db, (s) => s.files.fileHash('src/queue.ts'))).not.toBe(before);
  });

  it('records deleted, accumulates across syncs and forgets cleared entries', async () => {
    const fx = fixture();
    await fx.sync();
    withStore(fx.db, (s) => s.files.clearChanges(s.files.pendingChanges().map((c) => c.rel)));
    unlinkSync(join(fx.project, 'src', 'billing.ts'));
    await fx.sync();
    writeFileSync(join(fx.project, 'src', 'queue.ts'), 'export const q = 2;\n');
    await fx.sync();
    expect(changes(fx.db)).toEqual({ 'src/billing.ts': 'deleted', 'src/queue.ts': 'changed' });
    withStore(fx.db, (s) => s.files.clearChanges(['src/billing.ts']));
    expect(changes(fx.db)).toEqual({ 'src/queue.ts': 'changed' });
  });

  it('merges entries for one path: added stays added, added then deleted vanishes, deleted then added is changed', async () => {
    const fx = fixture();
    await fx.sync();
    withStore(fx.db, (s) => s.files.clearChanges(s.files.pendingChanges().map((c) => c.rel)));
    const fresh = join(fx.project, 'src', 'fresh.ts');
    writeFileSync(fresh, 'export const fresh = 1;\n');
    await fx.sync();
    writeFileSync(fresh, 'export const fresh = 2;\n');
    await fx.sync();
    expect(changes(fx.db)).toEqual({ 'src/fresh.ts': 'added' });
    unlinkSync(fresh);
    await fx.sync();
    expect(changes(fx.db)).toEqual({});

    const q = join(fx.project, 'src', 'queue.ts');
    unlinkSync(q);
    await fx.sync();
    writeFileSync(q, 'export const back = 1;\n');
    await fx.sync();
    expect(changes(fx.db)).toEqual({ 'src/queue.ts': 'changed' });
  });

  it('treats a file that becomes skipped as deleted and one that stops being skipped as added', async () => {
    const fx = fixture();
    await fx.sync();
    withStore(fx.db, (s) => s.files.clearChanges(s.files.pendingChanges().map((c) => c.rel)));
    const q = join(fx.project, 'src', 'queue.ts');
    writeFileSync(q, Buffer.from([0x50, 0x4b, 0x00, 0x01, 0x02, 0x00, 0x03]));
    await fx.sync();
    expect(changes(fx.db)).toEqual({ 'src/queue.ts': 'deleted' });
    expect(withStore(fx.db, (s) => s.files.fileHash('src/queue.ts'))).toBeNull();
    withStore(fx.db, (s) => s.files.clearChanges(['src/queue.ts']));
    writeFileSync(q, 'export const text = 1;\n');
    await fx.sync();
    expect(changes(fx.db)).toEqual({ 'src/queue.ts': 'added' });
  });

  it('hashes the redacted text: files that differ only in a secret have equal hashes', async () => {
    const fx = fixture();
    writeFileSync(join(fx.project, 'src', 'one.ts'), `export const hook = "${SECRET_SHAPES.slackWebhook}";\n`);
    writeFileSync(
      join(fx.project, 'src', 'two.ts'),
      `export const hook = "${SECRET_SHAPES.slackWebhook.replace('a1b2c3d4e5f6a7b8c9d0e1f2', 'z9y8x7w6v5u4t3s2r1q0p9o8')}";\n`,
    );
    writeFileSync(
      join(fx.project, 'src', 'three.ts'),
      `export const hook = "${SECRET_SHAPES.slackWebhook.replace('T0123ABCD', 'T9876ZYXW')}";\n`,
    );
    await fx.sync();
    withStore(fx.db, (s) => {
      const hashes = ['one', 'two', 'three'].map((n) => s.files.fileHash(`src/${n}.ts`));
      expect(hashes[0]).toMatch(/^[0-9a-f]{40}$/);
      expect(new Set(hashes).size).toBe(1);
    });
  });

  it('a forced full re-read of unchanged files logs nothing', async () => {
    const fx = fixture();
    await fx.sync();
    withStore(fx.db, (s) => s.files.clearChanges(s.files.pendingChanges().map((c) => c.rel)));
    // A changed exclude list changes the policy fingerprint, which re-reads every file.
    await syncProject({
      projectDir: fx.project,
      dbPath: fx.db,
      claudeDir: fx.claudeDir,
      excludeGlobs: ['nothing-matches/**'],
    });
    expect(changes(fx.db)).toEqual({});
    // A reset index-version and repo-schema force the same full re-read.
    withStore(fx.db, (s) => {
      s.meta.set('index-version', '0');
      s.meta.set('repo-schema', '0');
    });
    await syncProject({
      projectDir: fx.project,
      dbPath: fx.db,
      claudeDir: fx.claudeDir,
      excludeGlobs: ['nothing-matches/**'],
    });
    expect(changes(fx.db)).toEqual({});
  });

  it('reads a row with no content hash again and logs it as changed, since nothing says it is the same', async () => {
    const fx = fixture();
    await fx.sync();
    withStore(fx.db, (s) => {
      s.files.clearChanges(s.files.pendingChanges().map((c) => c.rel));
      rawSql(s, "UPDATE files SET content_hash = '' WHERE kind = 'repo'").run();
    });
    withStore(fx.db, (s) => s.meta.set('repo-schema', '0'));
    await fx.sync();
    const logged = changes(fx.db);
    expect(Object.keys(logged).length).toBeGreaterThan(0);
    expect(Object.values(logged).every((c) => c === 'changed')).toBe(true);
    expect(withStore(fx.db, (s) => s.files.fileHash('src/queue.ts'))).toMatch(/^[0-9a-f]{40}$/);
  });

  it('has one hash definition for whole and windowed reads', async () => {
    const dir = tempDir('fc-win-');
    made.push(dir);
    const abs = join(dir, 'big.ts');
    const body = Array.from({ length: 900 }, (_, i) => `export const v${i} = ${i}; // line ${i}`).join('\r\n');
    const redact = async (t: string): Promise<string> => (await redactTexts([t]))[0];
    for (const text of [`${body}\r\n`, body]) {
      writeFileSync(abs, text);
      const hasher = lineHasher();
      let windows = 0;
      for await (const w of readWindows(abs, { windowBytes: 4096, overlapBytes: 512, redact })) {
        hasher.add(w.lines);
        windows++;
      }
      expect(windows).toBeGreaterThan(3);
      expect(hasher.digest()).toBe(redactedTextHash(await redact(text)));
    }
  });
});
