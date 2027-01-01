import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import {
  parseAhead,
  type ParseJob,
  type ParseThread,
  type ParserThreads,
} from '../../../../../src/main/brain/index/sources/parse-ahead';
import type { ParsedSession } from '../../../../../src/main/brain/index/sources/types';

const MB = 1024 * 1024;

const job = (path: string, size = 20 * MB): ParseJob => ({
  file: { path, sessionId: path, size, mtimeMs: 0, inProjectDir: true },
  roots: ['/p'],
  sharedNames: [],
});
const parsedOf = (path: string): ParsedSession => ({
  sessionId: path,
  docs: [],
  cwds: [],
  unknownTypes: {},
  malformedLines: 0,
  exchanges: [],
});

/** A thread that answers only when the test says so. */
class FakeThread extends EventEmitter implements ParseThread {
  readonly asked: string[] = [];
  terminated = false;
  private current: string | null = null;
  postMessage(j: ParseJob): void {
    this.asked.push(j.file.path);
    this.current = j.file.path;
  }
  answer(): void {
    const path = this.current!;
    this.current = null;
    this.emit('message', { parsed: parsedOf(path) });
  }
  get busy(): boolean {
    return this.current !== null;
  }
  terminate(): Promise<number> {
    this.terminated = true;
    this.emit('exit', 1);
    return Promise.resolve(1);
  }
}

function pool(jobs: ParseJob[], over: Partial<ParserThreads> = {}) {
  const threads: FakeThread[] = [];
  const ahead = parseAhead(jobs, {
    workerFile: 'unused',
    cores: 16,
    availableBytes: 16 * 1024 * MB,
    spawn: () => {
      const t = new FakeThread();
      threads.push(t);
      return t;
    },
    ...over,
  });
  const asked = (): string[] => threads.flatMap((t) => t.asked).sort();
  const answerAll = (): void => {
    while (threads.some((t) => t.busy)) for (const t of threads) if (t.busy) t.answer();
  };
  return { ahead, threads, asked, answerAll };
}

const names = (n: number): string[] => Array.from({ length: n }, (_, i) => `f${String(i).padStart(2, '0')}`);

describe('parsing ahead on threads', () => {
  it('uses at most four threads, and never more than the cores less one', () => {
    const jobs = names(10).map((n) => job(n));
    expect(pool(jobs).threads).toHaveLength(4);
    expect(pool(jobs, { cores: 4 }).threads).toHaveLength(3);
    expect(pool(jobs, { cores: 2 }).ahead).toBeNull();
    expect(pool(jobs, { cores: 1 }).ahead).toBeNull();
    expect(pool(jobs, { threads: 1 }).ahead).toBeNull();
  });

  it('starts none when there is little to parse', () => {
    const small = [job('a', 15 * MB), job('b', 16 * MB)];
    expect(pool(small).ahead).toBeNull();
    expect(pool([...small, job('c', 2 * MB)]).threads.length).toBeGreaterThan(0);
    expect(pool([job('only', 500 * MB)]).ahead).toBeNull();
    expect(pool([]).ahead).toBeNull();
  });

  it('lets files wait up to a number of bytes, small ones going past a large one at the head', async () => {
    const jobs = [job('head', 60 * MB), ...names(20).map((n) => job(n, 10 * MB))];
    const p = pool(jobs, { waitingBytes: 100 * MB });
    // The head is still being parsed; the others go on until the bytes are used up.
    const [head, ...others] = p.threads;
    while (others.some((t) => t.busy)) for (const t of others) if (t.busy) t.answer();
    expect(p.asked()).toEqual(['f00', 'f01', 'f02', 'f03', 'head']);
    head.answer();
    p.answerAll();
    expect(p.asked()).toHaveLength(5);
    for (const [i, j] of jobs.entries()) {
      const taken = p.ahead!.take(j.file.path);
      p.answerAll();
      await expect(taken).resolves.toEqual(parsedOf(j.file.path));
      // Never more than the bytes from the one in hand on.
      const out = p.asked().length - i;
      expect(out).toBeLessThanOrEqual(10);
    }
    expect(p.asked()).toHaveLength(21);
    await p.ahead!.close();
  });

  it('gives a file above the bound out alone', async () => {
    const jobs = [job('a', 500 * MB), job('b', 10 * MB), job('c', 500 * MB)];
    const p = pool(jobs, { waitingBytes: 100 * MB });
    p.answerAll();
    expect(p.asked()).toEqual(['a']);
    await p.ahead!.take('a');
    // The one in hand still counts.
    expect(p.asked()).toEqual(['a']);
    const second = p.ahead!.take('b');
    p.answerAll();
    await expect(second).resolves.toEqual(parsedOf('b'));
    // With b in hand, c does not fit beside it.
    expect(p.asked()).toEqual(['a', 'b']);
    const third = p.ahead!.take('c');
    p.answerAll();
    await expect(third).resolves.toEqual(parsedOf('c'));
  });

  it('starts no thread when the computer is short of memory', () => {
    const jobs = names(8).map((n) => job(n));
    expect(pool(jobs, { availableBytes: 200 * MB }).ahead).toBeNull();
    expect(pool(jobs, { availableBytes: 200 * MB }).threads).toHaveLength(0);
    expect(pool(jobs, { availableBytes: 16 * 1024 * MB }).ahead).not.toBeNull();
  });

  it('gives nothing for the file of a thread that dies, and goes on with the others', async () => {
    const jobs = names(8).map((n) => job(n));
    const p = pool(jobs, { threads: 2 });
    const [dead, alive] = p.threads;
    dead.emit('error', new Error('boom'));
    dead.emit('exit', 1);
    await expect(p.ahead!.take('f00')).resolves.toBeNull();
    for (const j of jobs.slice(1)) {
      const taken = p.ahead!.take(j.file.path);
      if (alive.busy) alive.answer();
      p.answerAll();
      await expect(taken).resolves.toEqual(parsedOf(j.file.path));
    }
    expect(dead.asked).toEqual(['f00']);
  });

  it('counts a thread whose reply cannot be read as lost', async () => {
    const p = pool(
      names(6).map((n) => job(n)),
      { threads: 2 },
    );
    p.threads[0].emit('messageerror', new Error('cannot be cloned'));
    await expect(p.ahead!.take('f00')).resolves.toBeNull();
    expect(p.threads[0].terminated).toBe(true);
    expect(p.threads[1].terminated).toBe(false);
    await p.ahead!.close();
  });

  it('ends every thread once the last file is taken', async () => {
    const jobs = names(3).map((n) => job(n));
    const p = pool(jobs);
    p.answerAll();
    for (const j of jobs.slice(0, -1)) await p.ahead!.take(j.file.path);
    expect(p.threads.some((t) => t.terminated)).toBe(false);
    await expect(p.ahead!.take('f02')).resolves.toEqual(parsedOf('f02'));
    expect(p.threads.every((t) => t.terminated)).toBe(true);
  });

  it('gives nothing for a file its thread could not parse', async () => {
    const p = pool([job('a'), job('b')]);
    p.threads[0].emit('message', { failed: true });
    await expect(p.ahead!.take('a')).resolves.toBeNull();
    await p.ahead!.close();
  });

  it('gives nothing for any file once no thread is left, and when none can start', async () => {
    const jobs = names(8).map((n) => job(n));
    const p = pool(jobs);
    for (const t of p.threads) t.emit('exit', 1);
    for (const j of jobs) await expect(p.ahead!.take(j.file.path)).resolves.toBeNull();
    const none = parseAhead(jobs, {
      workerFile: 'unused',
      cores: 16,
      availableBytes: 16 * 1024 * MB,
      spawn: () => {
        throw new Error('cannot start');
      },
    });
    expect(none).toBeNull();
  });

  it('goes on past files that are never asked for', async () => {
    const jobs = names(20).map((n) => job(n));
    const p = pool(jobs);
    const taken = p.ahead!.take('f15');
    p.answerAll();
    await expect(taken).resolves.toEqual(parsedOf('f15'));
    // What lies before it and was not yet given out is not parsed.
    expect(p.asked()).not.toContain('f10');
    for (const name of names(20).slice(16)) {
      const rest = p.ahead!.take(name);
      p.answerAll();
      await expect(rest).resolves.toEqual(parsedOf(name));
    }
  });

  it('knows nothing of a file it was not given, and ends every thread when closed', async () => {
    const p = pool(names(6).map((n) => job(n)));
    await expect(p.ahead!.take('elsewhere')).resolves.toBeNull();
    await p.ahead!.close();
    expect(p.threads.every((t) => t.terminated)).toBe(true);
  });
});
