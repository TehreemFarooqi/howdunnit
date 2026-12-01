import { tempDir } from '../../../helpers/temp';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import type { NewDoc } from '../../../../src/main/brain/types';
import { isSeedClass } from '../../../../src/main/brain/understand/seed-files';
import { markStaleNotes } from '../../../../src/main/brain/understand/refresh';
import { handedOf, readOf, savePageReads, writtenFromOf } from '../../../../src/main/brain/understand/page-reads';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import type { NewNote, NoteLink } from '../../../../src/main/brain/model/note';
import type { HistoryLink } from '../../../../src/main/brain/model/note';
import { rawSql } from '../../../helpers/raw-sql';

const SHA = 'abc1234' + 'a'.repeat(33);
const NOW = 2_000_000;
const WROTE = 1_000;

let dir = '';
let store: Store;
let tree: NoteTree;

/** A synthetic indexed file: the rows `fileHash` and the top-level-directory check read. */
const addFile = (rel: string, hash: string): void => {
  const path = `C:/synthetic/${rel}`;
  rawSql(
    store,
    'INSERT OR REPLACE INTO files (path, kind, size, mtime_ms, present, info, content_hash) VALUES (?, ?, 1, 1, 1, ?, ?)',
  ).run(path, 'code', '{}', hash);
  rawSql(
    store,
    `INSERT OR REPLACE INTO file_index (path, rel, rel_lower, stem, lang, role, method, lines, path_tokens, symbol_tokens)
       VALUES (?, ?, ?, ?, 'ts', 'source', 'regex', 1, '', '')`,
  ).run(path, rel, rel.toLowerCase(), rel);
};
const dropFile = (rel: string): void => {
  rawSql(store, 'DELETE FROM file_index WHERE rel = ?').run(rel);
  rawSql(store, 'DELETE FROM files WHERE path = ?').run(`C:/synthetic/${rel}`);
};
const log = (rel: string, change: 'added' | 'changed' | 'deleted'): void => {
  rawSql(store, 'INSERT OR REPLACE INTO file_changes (rel, change, at) VALUES (?, ?, 1)').run(rel, change);
};
const link = (path: string): NoteLink => ({ path, start: 1, end: 5, section: '' });
const put = (id: string, links: string[], extra: Partial<NewNote> = {}, writtenFrom: string[] = []): void =>
  tree.put(
    {
      id,
      kind: id === 'overview' ? 'system' : 'feature',
      title: id,
      text: `text of ${id}`,
      links: links.map(link),
      related: [],
      status: 'ok',
      model: 'm',
      ...extra,
    },
    WROTE,
    { writtenFrom },
  );
const status = (id: string): string => tree.node(id)!.status;
const stamp = (id: string): number => tree.node(id)!.updatedAt;
const commitDoc = (sha: string): NewDoc => ({
  kind: 'commit',
  source: 'git',
  locator: sha,
  ts: 1,
  text: `Commit ${sha.slice(0, 7)} (2026-10-01): synthetic`,
});

beforeEach(() => {
  dir = tempDir('hd-refresh-');
  store = new Store(join(dir, 'index.db'));
  tree = new NoteTree(store);
  addFile('src/queue.ts', 'h-queue');
  addFile('src/worker.ts', 'h-worker');
  addFile('docs/guide.md', 'h-guide');
  addFile('README.md', 'h-readme');
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('markStaleNotes', () => {
  it('marks a note stale when a file it links to changed, and names the file', () => {
    put('queue', ['src/queue.ts']);
    put('guide', ['docs/guide.md']);
    log('src/queue.ts', 'changed');
    const r = markStaleNotes(store, NOW);
    expect(r.stale).toEqual([{ id: 'queue', because: ['src/queue.ts changed'] }]);
    expect(status('queue')).toBe('stale');
    expect(status('guide')).toBe('ok');
  });

  it('marks a note stale when a linked file was deleted and others remain', () => {
    put('queue', ['src/queue.ts', 'src/worker.ts']);
    dropFile('src/worker.ts');
    log('src/worker.ts', 'deleted');
    const r = markStaleNotes(store, NOW);
    expect(r.stale).toEqual([{ id: 'queue', because: ['src/worker.ts deleted'] }]);
    expect(r.dropped).toEqual([]);
  });

  it('marks a note stale when the snapshot hash differs from the file now, with no log entry', () => {
    put('queue', ['src/queue.ts']);
    addFile('src/queue.ts', 'h-queue-2');
    expect(markStaleNotes(store, NOW).stale.map((s) => s.id)).toEqual(['queue']);
  });

  it('marks a note stale when a snapshotted file is gone, with no log entry', () => {
    put('queue', ['src/queue.ts', 'src/worker.ts']);
    dropFile('src/worker.ts');
    expect(markStaleNotes(store, NOW).stale).toEqual([{ id: 'queue', because: ['src/worker.ts deleted'] }]);
  });

  it('marks a note stale when a new or changed file sits in a directory it links into', () => {
    put('queue', ['src/queue.ts']);
    put('guide', ['docs/guide.md']);
    addFile('src/retry.ts', 'h-retry');
    log('src/retry.ts', 'added');
    const r = markStaleNotes(store, NOW);
    expect(r.stale).toEqual([{ id: 'queue', because: ['src/retry.ts added in src'] }]);
    expect(r.uncovered).toEqual([]);
  });

  it('marks the overview on a new top-level directory', () => {
    put('overview', ['README.md']);
    put('queue', ['src/queue.ts']);
    addFile('tools/gen.ts', 'h-gen');
    log('tools/gen.ts', 'added');
    const r = markStaleNotes(store, NOW);
    expect(r.stale).toEqual([{ id: 'overview', because: ['new top-level directory tools'] }]);
    expect(status('queue')).toBe('ok');
  });

  it('marks the overview on a new Dockerfile, and not on an ordinary new root file', () => {
    put('overview', ['src/queue.ts']);
    addFile('notes.txt', 'h-n');
    log('notes.txt', 'added');
    expect(markStaleNotes(store, NOW).stale).toEqual([]);
    addFile('Dockerfile', 'h-d');
    log('Dockerfile', 'added');
    expect(markStaleNotes(store, NOW).stale).toEqual([{ id: 'overview', because: ['new Dockerfile'] }]);
  });

  it('marks a note stale when a commit it cites is gone, and when a session or memory locator is gone', () => {
    store.docs.replaceSource('git', [commitDoc(SHA)]);
    store.docs.replaceSource('C:/synthetic/s.jsonl', [
      { kind: 'message', source: 'C:/synthetic/s.jsonl', locator: 's1#turn-1', ts: 1, text: 'hello' },
    ]);
    store.docs.replaceSource('C:/synthetic/m.md', [
      { kind: 'memory', source: 'C:/synthetic/m.md', locator: 'm1#1', ts: 1, text: 'remember' },
    ]);
    const good: HistoryLink = { type: 'commit', sha: SHA };
    put('kept', ['src/queue.ts'], { history: [good] });
    put('rebased', ['src/worker.ts'], { history: [{ type: 'commit', sha: 'def5678' + 'c'.repeat(33) }] });
    put('talk', ['docs/guide.md'], { history: [{ type: 'session', locator: 's9#turn-1' }] });
    put('mem', ['README.md'], { history: [{ type: 'memory', locator: 'm9#1' }] });
    const r = markStaleNotes(store, NOW);
    expect(r.stale.map((s) => s.id).sort()).toEqual(['mem', 'rebased', 'talk']);
    expect(status('kept')).toBe('ok');
    expect(r.stale.find((s) => s.id === 'rebased')!.because[0]).toMatch(/commit def5678/);
  });

  it('puts a note whose linked files are all deleted in dropped, with status dropped, not stale', () => {
    put('gone', ['src/worker.ts']);
    put('other', ['src/queue.ts']);
    dropFile('src/worker.ts');
    log('src/worker.ts', 'deleted');
    const r = markStaleNotes(store, NOW);
    expect(r.dropped).toEqual(['gone']);
    expect(r.stale).toEqual([]);
    expect(status('gone')).toBe('dropped');
  });

  it('lists a changed file that no note covers as uncovered', () => {
    put('queue', ['src/queue.ts']);
    addFile('scripts/deploy.ts', 'h-s');
    log('scripts/deploy.ts', 'changed');
    const r = markStaleNotes(store, NOW);
    expect(r.uncovered).toEqual(['scripts/deploy.ts']);
    expect(r.stale).toEqual([]);
  });

  it('leaves notes that are not affected byte for byte, and empties the change log', () => {
    put('queue', ['src/queue.ts']);
    put('guide', ['docs/guide.md']);
    const before = JSON.stringify(tree.node('guide'));
    log('src/queue.ts', 'changed');
    log('scripts/deploy.ts', 'changed');
    markStaleNotes(store, NOW);
    expect(JSON.stringify(tree.node('guide'))).toBe(before);
    expect(stamp('guide')).toBe(WROTE);
    expect(stamp('queue')).toBe(WROTE);
    expect(tree.node('queue')!.staleAt).toBe(NOW);
    expect(tree.node('guide')!.staleAt).toBeNull();
    expect(store.files.pendingChanges()).toEqual([]);
  });

  it('clears stale_at when the note is rewritten', () => {
    put('queue', ['src/queue.ts']);
    log('src/queue.ts', 'changed');
    markStaleNotes(store, NOW);
    put('queue', ['src/queue.ts']);
    expect(tree.node('queue')!.staleAt).toBeNull();
    expect(status('queue')).toBe('ok');
  });

  it('is all or nothing: a failure midway leaves the statuses and the change log as they were', () => {
    put('a-queue', ['src/queue.ts']);
    put('b-guide', ['docs/guide.md'], { history: [{ type: 'commit', sha: SHA }] });
    store.docs.replaceSource('git', [commitDoc('def5678' + 'c'.repeat(33))]);
    log('src/queue.ts', 'changed');
    const spy = vi.spyOn(store.docs, 'docsByLocator').mockImplementation(() => {
      throw new Error('boom');
    });
    expect(() => markStaleNotes(store, NOW)).toThrow('boom');
    spy.mockRestore();
    expect(status('a-queue')).toBe('ok');
    expect(store.files.pendingChanges().map((c) => c.rel)).toEqual(['src/queue.ts']);
  });

  it('does not call history gone when that history was never indexed', () => {
    put('rebased', ['src/worker.ts'], { history: [{ type: 'commit', sha: SHA }] });
    put('talk', ['docs/guide.md'], {
      history: [
        { type: 'session', locator: 's9#turn-1' },
        { type: 'memory', locator: 'm9#1' },
      ],
    });
    expect(markStaleNotes(store, NOW).stale).toEqual([]);
  });

  it('ignores the batch of a first sync and clears the baseline marker', () => {
    put('overview', ['README.md']);
    put('queue', ['src/queue.ts']);
    store.meta.set('changes-baseline', 'initial');
    for (const rel of ['src/queue.ts', 'README.md', 'Dockerfile', 'tools/gen.ts']) log(rel, 'added');
    const r = markStaleNotes(store, NOW);
    expect(r).toEqual({ stale: [], dropped: [], uncovered: [] });
    expect(store.files.pendingChanges()).toEqual([]);
    expect(store.meta.get('changes-baseline')).toBeUndefined();
  });

  it('does not mark a note stale only because it was written before snapshots', () => {
    put('queue', ['src/queue.ts']);
    rawSql(store, 'DELETE FROM note_files').run();
    addFile('src/queue.ts', 'h-other');
    expect(markStaleNotes(store, NOW).stale).toEqual([]);
    log('src/queue.ts', 'changed');
    expect(markStaleNotes(store, NOW).stale.map((s) => s.id)).toEqual(['queue']);
  });

  it('upgrade: a note linking README.md after the upgrade sync removed README is dropped, or stale if it has other links', () => {
    put('only', ['README.md']);
    put('also', ['README.md', 'src/queue.ts']);
    rawSql(store, 'DELETE FROM note_files').run();
    dropFile('README.md');
    log('README.md', 'deleted');
    const r = markStaleNotes(store, NOW);
    expect(r.dropped).toEqual(['only']);
    expect(r.stale).toEqual([{ id: 'also', because: ['README.md deleted'] }]);
  });

  it('keeps the because lines to paths: no note text', () => {
    put('queue', ['src/queue.ts']);
    log('src/queue.ts', 'changed');
    expect(JSON.stringify(markStaleNotes(store, NOW))).not.toContain('text of');
  });
});

describe('a page is current while the files it was written from are unchanged', () => {
  const retry = (): void => addFile('lib/retry.ts', 'h-retry');

  it('is stale when a file the writer read but the page does not cite changed', () => {
    retry();
    put('queue', ['src/queue.ts'], {}, ['lib/retry.ts']);
    expect(tree.snapshot('queue').map((s) => s.rel)).toEqual(['lib/retry.ts', 'src/queue.ts']);
    addFile('lib/retry.ts', 'h-retry-2');
    expect(markStaleNotes(store, NOW).stale).toEqual([{ id: 'queue', because: ['lib/retry.ts changed'] }]);
    expect(status('queue')).toBe('stale');
  });

  it('is not stale when a file that was only a search hit changed', () => {
    retry();
    const reads = [
      readOf('search', { query: 'retry' }, 'lib/retry.ts:3 retry()'),
      readOf('read_range', { path: 'src/queue.ts' }, 'src/queue.ts lines 1-5 of 9 total'),
    ];
    put('queue', ['src/queue.ts'], {}, writtenFromOf(reads));
    addFile('lib/retry.ts', 'h-retry-2');
    expect(markStaleNotes(store, NOW).stale).toEqual([]);
  });

  it('counts the handed files and the read files, each once, and nothing else', () => {
    const reads = [
      handedOf({ file: 'src/queue.ts', from: 1, to: 5 }),
      readOf('read_range', {}, 'lib/retry.ts lines 1-5 of 9'),
      readOf('read_range', {}, 'lib/retry.ts lines 6-9 of 9'),
      readOf('find_symbol', {}, 'src/worker.ts:2 retry'),
    ];
    expect(writtenFromOf(reads)).toEqual(['src/queue.ts', 'lib/retry.ts']);
  });

  it('judges a page by its snapshot alone, so its reading record is not consulted', () => {
    retry();
    put('queue', ['src/queue.ts']);
    savePageReads(store, 'queue', [readOf('read_range', {}, 'lib/retry.ts lines 1-5 of 9')]);
    log('lib/retry.ts', 'changed');
    expect(markStaleNotes(store, NOW).stale).toEqual([]);
    expect(tree.snapshot('queue').map((s) => s.rel)).toEqual(['src/queue.ts']);
    log('src/queue.ts', 'changed');
    expect(markStaleNotes(store, NOW).stale.map((s) => s.id)).toEqual(['queue']);
  });

  it('is not dropped when only a file it read is gone, and is stale', () => {
    retry();
    put('queue', ['src/queue.ts'], {}, ['lib/retry.ts']);
    dropFile('lib/retry.ts');
    const r = markStaleNotes(store, NOW);
    expect(r.dropped).toEqual([]);
    expect(r.stale).toEqual([{ id: 'queue', because: ['lib/retry.ts deleted'] }]);
  });
});

describe('note snapshot', () => {
  it('put records the hash of each distinct indexed linked file and replaces it on a rewrite', () => {
    put('queue', ['src/queue.ts', 'src/queue.ts', 'src/ghost.ts']);
    expect(tree.snapshot('queue')).toEqual([{ rel: 'src/queue.ts', hash: 'h-queue' }]);
    addFile('src/queue.ts', 'h-queue-2');
    put('queue', ['src/queue.ts']);
    expect(tree.snapshot('queue')).toEqual([{ rel: 'src/queue.ts', hash: 'h-queue-2' }]);
    tree.remove('queue');
    expect(tree.snapshot('queue')).toEqual([]);
  });
});

describe('isSeedClass', () => {
  it('recognises containers, CI, infrastructure, manifests and entry scripts', () => {
    for (const rel of [
      'Dockerfile',
      'api/Dockerfile.dev',
      'docker-compose.yml',
      'compose.yaml',
      '.github/workflows/ci.yml',
      'infra/main.tf',
      'package.json',
      'svc/go.mod',
      'Makefile',
      'Procfile',
      'src/main.ts',
      'manage.py',
    ]) {
      expect(isSeedClass(rel), rel).toBe(true);
    }
    for (const rel of ['src/queue.ts', 'README.md', 'docs/guide.md', 'notes.txt'])
      expect(isSeedClass(rel), rel).toBe(false);
  });
});
