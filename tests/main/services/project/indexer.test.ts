import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CoverageSummary, IndexProgress } from '../../../../src/shared/types';

class FakeWorker extends EventEmitter {
  terminate = vi.fn(async () => {
    this.emit('exit', 1);
    return 1;
  });
}
const project = { id: 'abc123', name: 'example', path: 'C:\\work\\example' };
const summary = { codeFiles: 4 } as CoverageSummary;

beforeEach(() => vi.resetModules());

async function start(spawnInto: FakeWorker, onProgress: (p: IndexProgress) => void = () => {}) {
  const indexer = await import('../../../../src/main/services/project/indexer');
  const spawned: unknown[] = [];
  const result = indexer.startIndex({
    project,
    dbPath: 'C:\\data\\abc123.db',
    workerFile: 'C:\\app\\out\\main\\brain-worker.js',
    onProgress,
    spawn: (file, input) => {
      spawned.push([file, input]);
      return spawnInto as never;
    },
  });
  return { indexer, result, spawned };
}

describe('startIndex', () => {
  it('starts the worker with the project folder and index file chosen by main', async () => {
    const w = new FakeWorker();
    const { result, spawned } = await start(w);
    expect(spawned).toEqual([
      ['C:\\app\\out\\main\\brain-worker.js', { projectDir: 'C:\\work\\example', dbPath: 'C:\\data\\abc123.db' }],
    ]);
    w.emit('message', { type: 'done', summary });
    await expect(result).resolves.toBe(summary);
  });

  it('forwards progress with the project id', async () => {
    const w = new FakeWorker();
    const seen: IndexProgress[] = [];
    const { result } = await start(w, (p) => seen.push(p));
    w.emit('message', { type: 'progress', progress: { phase: 'code', done: 1, total: 4 } });
    w.emit('message', { type: 'done', summary });
    await result;
    expect(seen).toEqual([{ projectId: 'abc123', phase: 'code', done: 1, total: 4 }]);
  });

  it('logs the worker error by name and code only', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const w = new FakeWorker();
      const { result } = await start(w);
      w.emit('error', Object.assign(new Error('C:\\work\\example failed'), { code: 'ERR_WORKER_INIT_FAILED' }));
      await expect(result).rejects.toThrow('Indexing failed (worker error).');
      expect(warn).toHaveBeenCalledWith('[index] the index worker failed: Error (ERR_WORKER_INIT_FAILED)');
    } finally {
      warn.mockRestore();
    }
  });

  it('rejects with the worker’s short message, and a second start while running', async () => {
    const w = new FakeWorker();
    const { indexer, result } = await start(w);
    expect(indexer.isIndexing('abc123')).toBe(true);
    await expect(start(new FakeWorker()).then((s) => s.result)).rejects.toThrow('Already indexing this project.');
    w.emit('message', { type: 'error', message: 'Indexing failed (ENOENT)' });
    await expect(result).rejects.toThrow('Indexing failed (ENOENT)');
    expect(indexer.isIndexing('abc123')).toBe(false);
  });

  it('marks a message the person can act on, so that it reaches them', async () => {
    const w = new FakeWorker();
    const { result } = await start(w);
    w.emit('message', { type: 'error', message: 'what to do', actionable: true });
    await expect(result).rejects.toMatchObject({ name: 'IndexProblemError', message: 'what to do' });
  });

  it('can be cancelled', async () => {
    const w = new FakeWorker();
    const { indexer, result } = await start(w);
    expect(indexer.cancelIndex('abc123')).toBe(true);
    await expect(result).rejects.toThrow('Indexing cancelled.');
    await expect(result).rejects.toMatchObject({ name: 'IndexCancelledError' });
    expect(indexer.cancelIndex('abc123')).toBe(false);
  });

  it('reports a worker that dies or throws without leaking its text', async () => {
    const w = new FakeWorker();
    const { result } = await start(w);
    w.emit('error', new Error('secret C:\\Users\\me\\private'));
    await expect(result).rejects.toThrow('Indexing failed (worker error).');
    const w2 = new FakeWorker();
    const { result: r2 } = await start(w2);
    w2.emit('exit', 1);
    await expect(r2).rejects.toThrow('Indexing stopped before it finished.');
  });

  it('a worker error with no done message fails the index, frees the project and stops the worker', async () => {
    const w = new FakeWorker();
    const { indexer, result } = await start(w);
    w.emit('error', new Error('boom at C:\\Users\\me\\secret'));
    const failure = await result.catch((e: Error) => e);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).not.toContain('secret');
    expect((failure as Error).message).not.toContain('boom');
    expect(indexer.isIndexing('abc123')).toBe(false);
    expect(w.terminate).toHaveBeenCalled();
  });

  it('a second request for a running project is rejected without starting another worker', async () => {
    const w = new FakeWorker();
    const { indexer, result } = await start(w);
    const spawn = vi.fn();
    await expect(
      indexer.startIndex({ project, dbPath: 'x.db', workerFile: 'w.js', onProgress: () => {}, spawn }),
    ).rejects.toThrow('Already indexing this project.');
    expect(spawn).not.toHaveBeenCalled();
    w.emit('message', { type: 'done', summary });
    await result;
  });
});

describe('terminateAllIndexing (app quit)', () => {
  it('terminates the running worker and leaves nothing running', async () => {
    const a = new FakeWorker();
    const indexer = await import('../../../../src/main/services/project/indexer');
    const ra = indexer.startIndex({
      dbPath: 'x.db',
      workerFile: 'w.js',
      onProgress: () => {},
      project: { ...project, id: 'aaa' },
      spawn: () => a as never,
    });
    const settled = Promise.allSettled([ra]);
    indexer.terminateAllIndexing();
    expect(a.terminate).toHaveBeenCalled();
    await settled;
    expect(indexer.isIndexing('aaa')).toBe(false);
  });

  it('is a no-op when nothing runs', async () => {
    const indexer = await import('../../../../src/main/services/project/indexer');
    expect(() => indexer.terminateAllIndexing()).not.toThrow();
  });
});

describe('progress and the one-at-a-time rule', () => {
  it('uses explicit fields only: a worker key cannot override the project id', async () => {
    const w = new FakeWorker();
    const seen: unknown[] = [];
    const { result } = await start(w, (p) => seen.push(p));
    w.emit('message', { type: 'progress', progress: { phase: 'git', done: 2, total: 5, projectId: 'evil', extra: 1 } });
    w.emit('message', { type: 'done', summary });
    await result;
    expect(seen).toEqual([{ projectId: 'abc123', phase: 'git', done: 2, total: 5 }]);
  });

  it('a throwing progress callback does not break the job', async () => {
    const w = new FakeWorker();
    const { result } = await start(w, () => {
      throw new Error('window gone');
    });
    expect(() => w.emit('message', { type: 'progress', progress: { phase: 'code', done: 1, total: 4 } })).not.toThrow();
    w.emit('message', { type: 'done', summary });
    await expect(result).resolves.toBe(summary);
  });

  it('only one project indexes at a time', async () => {
    const a = new FakeWorker();
    const { indexer, result } = await start(a);
    const spawn = vi.fn();
    await expect(
      indexer.startIndex({
        project: { ...project, id: 'other1' },
        dbPath: 'x.db',
        workerFile: 'w.js',
        onProgress: () => {},
        spawn,
      }),
    ).rejects.toThrow('Another project is indexing. Try again when it finishes.');
    expect(spawn).not.toHaveBeenCalled();
    a.emit('message', { type: 'done', summary });
    await result;
  });
});
