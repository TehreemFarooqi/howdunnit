import { existsSync } from 'node:fs';
import { foundBy, readyOverview, type Found } from '../../brain/answer/given';
import type { Embedder } from '../../brain/embed/embedder';
import { Store } from '../../brain/index/store';
import { Lookup, TALK_CHARS } from '../../brain/lookup/lookup';
import { errorTag } from '../../brain/model/errors';
import { withoutSpeakerLabel } from '../../brain/meeting/transcript';
import { notesInUse, readConsent } from '../notes/notes-usable';

// The lookups held in memory, one for each index file: the active project's and the one of a running meeting. A project is
// loaded ahead of its first question, only while its agreement is on, and loaded again beside the one held when its index
// moved on. Only index paths, pieces of the redacted index and what was read from it are kept; nothing heard or typed.

/** The heard turns that count as what was said before. */
const TALK_TURNS = 14;
/**
 * Minimum cosine similarity against a project's loaded vectors for an automatically detected meeting question to run an
 * answer call. Calibrated across 6 prepared repos (60/60 real meeting questions and 48/48 standalone questions >= 0.64;
 * 0 non-duplicate code/why/other_code questions lost across 14 dev+holdout meetings). Manual Asks and typed questions
 * never use this gate.
 */
export const AUTO_RELEVANCE_MIN_COS = 0.64;
/** Maximum cached query vectors kept in memory so an answer's `find` reuses the vector made by `checkAutoRelevance`. */
const QUERY_VECTOR_CACHE_MAX = 8;

type Held = 'active' | 'meeting';

interface Loading {
  done: Promise<void>;
  /** Stops the load and lets its index file go at once, so the file can be removed. */
  stop(): void;
}

interface Entry {
  lookup?: Lookup;
  loading?: Loading;
  /** The questions that waited for this one and have not been put together yet: it is kept for them. */
  holds: number;
}

export class Lookups {
  private readonly entries = new Map<string, Entry>();
  private readonly held: Partial<Record<Held, string>> = {};
  /** Short-lived in-memory cache of query vectors, keyed by question text; cleared when a meeting ends or a project is dropped. */
  private readonly queryVectors = new Map<string, Float32Array>();

  /** True while a lookup of this index is in memory. */
  holds(dbPath: string): boolean {
    return this.entries.get(dbPath)?.lookup !== undefined;
  }

  /** Loads this index ahead of a question, as the active project's or the meeting's. Never rejects. */
  warm(dbPath: string, as: Held): Promise<void> {
    this.keep(dbPath, as);
    return this.load(dbPath);
  }

  /** Loads this index again if it is the active project's or the meeting's: a preparation or a catch-up has just changed it. */
  async reload(dbPath: string): Promise<void> {
    if (dbPath !== this.held.active && dbPath !== this.held.meeting) return;
    // A load that is running may have read before the last write, so the index is looked at once more after it.
    await this.load(dbPath);
    if (this.entries.has(dbPath)) await this.load(dbPath);
  }

  /** The meeting is over: its project is let go, unless it is the active one or a question still waits for it. */
  endMeeting(): void {
    this.queryVectors.clear();
    const path = this.held.meeting;
    delete this.held.meeting;
    if (path !== undefined && path !== this.held.active && !this.entries.get(path)?.holds) this.drop(path);
  }

  /** Forgets this index and stops its load: the project, its index or its agreement is gone. */
  drop(dbPath: string): void {
    this.queryVectors.clear();
    const entry = this.entries.get(dbPath);
    this.entries.delete(dbPath);
    entry?.loading?.stop();
  }

  /**
   * Waits until this project is held for a question, unless it already is, until `signal` stops the question or the project
   * is dropped. It is then kept, also when another becomes the active one, until what is returned is called. To be awaited
   * before the question opens the index, which must not stay open through a long wait. Never rejects.
   */
  async ready(dbPath: string, signal?: AbortSignal): Promise<() => void> {
    if (this.held.meeting !== dbPath) this.keep(dbPath, 'active');
    const work = this.entries.get(dbPath)?.lookup ? undefined : this.load(dbPath);
    const entry = this.entries.get(dbPath);
    if (entry) entry.holds++;
    if (work) await unless(signal, work);
    return () => {
      if (!entry || --entry.holds > 0 || this.entries.get(dbPath) !== entry) return;
      if (dbPath !== this.held.active && dbPath !== this.held.meeting) this.drop(dbPath);
    };
  }

  /**
   * What is looked up for one question of a project whose notes are in use (the caller checks that), or null when it cannot be.
   * A project held in memory answers, also when its index moved on since; one that is not held is not waited for here (see
   * `ready`). `store` is open on the same index.
   */
  async find(
    dbPath: string,
    store: Store,
    q: { question: string; turns?: readonly string[] },
    o: { embedder: Embedder | null; ms: number; signal?: AbortSignal },
  ): Promise<Found | null> {
    try {
      const before = this.entries.get(dbPath)?.lookup;
      if (o.signal?.aborted || !before) return null;
      if (before.stamp !== store.lookup.stamp()) void this.load(dbPath);
      const talk = (q.turns ?? [])
        .slice(-TALK_TURNS)
        .map((t) => withoutSpeakerLabel(t).slice(-TALK_CHARS))
        .join(' ')
        .slice(-TALK_CHARS);
      // Each is waited for by itself: a long talk that takes too long must not take the question's own vector with it.
      const [vector, talkVector] = await Promise.all([
        this.embedQuery(q.question, o.embedder, o.ms),
        talk ? vectorOf(o.embedder, talk, o.ms) : Promise.resolve(null),
      ]);
      if (o.signal?.aborted) return null;
      const lookup = this.entries.get(dbPath)?.lookup;
      const found =
        lookup &&
        (await foundBy(lookup, store, {
          question: q.question,
          vector,
          talk: talk ? { text: talk, vector: talkVector ?? null } : null,
        }));
      // After the last wait: the project, its index or its agreement may have gone meanwhile, and then nothing is given.
      if (o.signal?.aborted) return null;
      if (readConsent(store)?.on !== true) {
        this.drop(dbPath);
        return null;
      }
      return this.entries.get(dbPath)?.lookup && found ? found : null;
    } catch (err) {
      console.warn(`[lookup] nothing could be looked up: ${errorTag(err)}`);
      return null;
    }
  }

  /**
   * Checks whether an automatically detected question matches this project's loaded vectors, and returns its query
   * vector (cached briefly in memory so the answer's `find` reuses it without embedding twice). Fails open
   * (`relevant: true`) when the project or embedder is not loaded, when the index has no vectors, or on timeout.
   */
  async checkAutoRelevance(
    dbPath: string,
    question: string,
    o: { embedder: Embedder | null; ms: number; signal?: AbortSignal },
  ): Promise<{ relevant: boolean; vector: Float32Array | null }> {
    try {
      if (o.signal?.aborted) return { relevant: true, vector: null };
      const vector = await this.embedQuery(question, o.embedder, o.ms);
      if (o.signal?.aborted || !vector) return { relevant: true, vector: null };
      const lookup = this.entries.get(dbPath)?.lookup;
      if (!lookup) return { relevant: true, vector };
      const score = lookup.relevance(vector);
      return { relevant: score === null || score >= AUTO_RELEVANCE_MIN_COS, vector };
    } catch {
      return { relevant: true, vector: null };
    }
  }

  /** Reuses a recently embedded query vector when available, else embeds and caches it (bounded in memory). */
  private async embedQuery(text: string, embedder: Embedder | null, ms: number): Promise<Float32Array | null> {
    const cached = this.queryVectors.get(text);
    if (cached) {
      // Refresh LRU position.
      this.queryVectors.delete(text);
      this.queryVectors.set(text, cached);
      return cached;
    }
    const vector = await vectorOf(embedder, text, ms);
    if (vector) {
      if (this.queryVectors.size >= QUERY_VECTOR_CACHE_MAX) {
        const oldest = this.queryVectors.keys().next().value;
        if (oldest !== undefined) this.queryVectors.delete(oldest);
      }
      this.queryVectors.set(text, vector);
    }
    return vector;
  }

  /** Makes this index one of the two held, and forgets whatever is neither. */
  private keep(dbPath: string, as: Held): void {
    this.held[as] = dbPath;
    for (const path of [...this.entries.keys()])
      if (path !== this.held.active && path !== this.held.meeting && !this.entries.get(path)!.holds) this.drop(path);
  }

  /** Loads this index if it is not held as it is now; one load at a time for an index. Never rejects. */
  private load(dbPath: string): Promise<void> {
    const entry = this.entries.get(dbPath) ?? { holds: 0 };
    if (entry.loading) return entry.loading.done;
    let store: Store | undefined;
    const close = (): void => {
      store?.close();
      store = undefined;
    };
    try {
      // Opening a path that holds no index would make one.
      if (!existsSync(dbPath)) {
        this.drop(dbPath);
        return Promise.resolve();
      }
      store = new Store(dbPath);
      if (readConsent(store)?.on !== true) {
        close();
        this.drop(dbPath);
        return Promise.resolve();
      }
      if (!notesInUse(store) || entry.lookup?.stamp === store.lookup.stamp()) {
        close();
        return Promise.resolve();
      }
    } catch (err) {
      close();
      // A lookup that cannot be brought up to date must not go on answering.
      entry.lookup = undefined;
      console.warn(`[lookup] a project could not be loaded: ${errorTag(err)}`);
      return Promise.resolve();
    }
    this.entries.set(dbPath, entry);
    const controller = new AbortController();
    const loading: Loading = {
      done: Promise.resolve(),
      stop: () => {
        controller.abort();
        close();
      },
    };
    entry.loading = loading;
    loading.done = Lookup.load(store, { signal: controller.signal })
      .then(
        (lookup) => {
          entry.lookup = lookup;
          if (store) readyOverview(store, lookup);
        },
        (err: unknown) => {
          if (controller.signal.aborted) return;
          entry.lookup = undefined;
          console.warn(`[lookup] a project could not be loaded: ${errorTag(err)}`);
        },
      )
      .finally(() => {
        close();
        if (entry.loading === loading) entry.loading = undefined;
      });
    return loading.done;
  }
}

/** The vector of this text from the model if it is loaded and quick enough; none otherwise. */
async function vectorOf(embedder: Embedder | null, text: string, ms: number): Promise<Float32Array | null> {
  if (!embedder) return null;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), ms)));
  try {
    return await Promise.race([embedder.embed(text, 'query'), late]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The work, or nothing once the signal stops the wait for it. */
function unless(signal: AbortSignal | undefined, work: Promise<void>): Promise<void> {
  if (!signal) return work;
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = (): void => resolve();
    signal.addEventListener('abort', stop, { once: true });
    void work.finally(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    });
  });
}

/** The app's lookups. */
export const lookups = new Lookups();
