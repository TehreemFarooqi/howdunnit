import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import type { ParsedSession, SessionFile } from './types';

// Conversation files are parsed ahead of the sync on a few threads, since parsing is where the time goes. A thread is given a
// path and gives back what was parsed of it; what is kept, redacted and stored is decided by the sync, in its own order.
// Whatever goes wrong with a thread, the sync is told nothing was parsed and parses the file itself.

const MB = 1024 * 1024;
export const MAX_PARSE_THREADS = 4;
/** Below this many bytes to parse, starting threads is not worth it. */
export const PARSE_THREADS_FROM = 32 * MB;
/**
 * Bytes of source that may be given out and not yet done with, together; one file larger than this goes alone. A bound on
 * bytes lets the other threads go on past a large file at the head.
 */
const WAITING_BYTES = 1024 * MB;
/**
 * With less memory than this to be had, no thread's heap is added to it. A thread is given no heap limit of its own: a
 * large string that does not fit one aborts the whole process, not the thread.
 */
const MEMORY_FOR_THREADS = 3072 * MB;

export interface ParseJob {
  file: SessionFile;
  roots: string[];
  sharedNames: string[];
}

export type ParseReply = { parsed: ParsedSession } | { failed: true };

/** What is used of a worker thread. */
export interface ParseThread {
  postMessage(job: ParseJob): void;
  on(event: 'message', listener: (reply: ParseReply) => void): unknown;
  on(event: 'messageerror' | 'error' | 'exit', listener: () => void): unknown;
  terminate(): Promise<unknown>;
}

export interface ParserThreads {
  /** The built entry of the parse thread (`session-worker`). */
  workerFile: string;
  /** At most this many threads; 1 parses in the sync itself. */
  threads?: number;
  /**
   * A test or a measurement may stand in for the thread, the computer's cores and memory to be had, the size from which
   * threads start and the bytes that may wait.
   */
  spawn?: (file: string) => ParseThread;
  cores?: number;
  availableBytes?: number;
  minBytes?: number;
  waitingBytes?: number;
}

export interface ParseAhead {
  /**
   * What a thread parsed of this file, or null when none did. Asked in the order of the jobs: the file asked for before is
   * then done with.
   */
  take(path: string): Promise<ParsedSession | null>;
  /** Ends every thread. */
  close(): Promise<void>;
}

interface Slot {
  job: ParseJob;
  /** Given to a thread and not yet done with. */
  held: boolean;
  parsed: Promise<ParsedSession | null>;
  settle(parsed: ParsedSession | null): void;
}

interface Member {
  thread: ParseThread;
  current: Slot | null;
}

/** Null when nothing is to be parsed ahead: little to parse, too few cores, or no thread could start. */
export function parseAhead(jobs: readonly ParseJob[], o: ParserThreads): ParseAhead | null {
  const count = Math.min(
    o.threads ?? MAX_PARSE_THREADS,
    MAX_PARSE_THREADS,
    (o.cores ?? availableParallelism()) - 1,
    jobs.length,
  );
  const bytes = jobs.reduce((sum, j) => sum + j.file.size, 0);
  if (count < 2 || bytes < (o.minBytes ?? PARSE_THREADS_FROM)) return null;
  // Not os.freemem(): on macOS that leaves out the memory the system gives back on demand, and is small on an idle computer.
  if ((o.availableBytes ?? process.availableMemory()) < MEMORY_FOR_THREADS) return null;
  const bound = o.waitingBytes ?? WAITING_BYTES;

  const slots = jobs.map((job): Slot => {
    let settle!: Slot['settle'];
    const parsed = new Promise<ParsedSession | null>((resolve) => (settle = resolve));
    return { job, held: false, parsed, settle };
  });
  const at = new Map(slots.map((s, i) => [s.job.file.path, i]));
  const members = new Set<Member>();
  /** The next job to give out, and the first that is not done with. */
  let next = 0;
  let done = 0;
  let heldBytes = 0;
  let closed = false;

  const dispatch = (): void => {
    for (const member of members) {
      const slot = slots[next];
      if (!slot || closed) return;
      if (member.current) continue;
      if (heldBytes > 0 && heldBytes + slot.job.file.size > bound) return;
      next += 1;
      slot.held = true;
      heldBytes += slot.job.file.size;
      member.current = slot;
      try {
        member.thread.postMessage(slot.job);
      } catch {
        lose(member);
      }
    }
  };
  /** A thread that is gone: its file is the sync's to parse, and once none is left so is every file not given out. */
  const lose = (member: Member): void => {
    if (!members.delete(member)) return;
    member.current?.settle(null);
    member.current = null;
    void member.thread.terminate().catch(() => undefined);
    if (members.size === 0) for (const slot of slots.slice(next)) slot.settle(null);
    else dispatch();
  };

  const spawn = o.spawn ?? ((file: string): ParseThread => new Worker(file));
  const close = async (): Promise<void> => {
    closed = true;
    const ending = [...members].map((m) => {
      m.current?.settle(null);
      return m.thread.terminate().catch(() => undefined);
    });
    members.clear();
    await Promise.all(ending);
  };
  for (let i = 0; i < count; i++) {
    let thread: ParseThread;
    try {
      thread = spawn(o.workerFile);
    } catch {
      break;
    }
    const member: Member = { thread, current: null };
    members.add(member);
    thread.on('message', (reply: ParseReply) => {
      member.current?.settle('parsed' in reply ? reply.parsed : null);
      member.current = null;
      dispatch();
    });
    thread.on('messageerror', () => lose(member));
    thread.on('error', () => lose(member));
    thread.on('exit', () => lose(member));
  }
  if (members.size === 0) return null;
  dispatch();

  const release = (slot: Slot): void => {
    if (slot.held) {
      slot.held = false;
      heldBytes -= slot.job.file.size;
    }
    // Nothing of it is kept.
    slot.parsed = Promise.resolve(null);
  };

  return {
    take(path) {
      const i = at.get(path);
      if (i === undefined || i < done) return Promise.resolve(null);
      while (done < i) release(slots[done++]);
      // Files passed over and not yet given out are not given out at all.
      for (; next < done; next++) slots[next].settle(null);
      dispatch();
      const { parsed } = slots[i];
      // With the last one in, the threads have nothing more to do; the sync may still have long work of another kind.
      return i < slots.length - 1 ? parsed : parsed.then(async (last) => (await close(), last));
    },
    close,
  };
}
