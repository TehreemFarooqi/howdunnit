import type { BuildStageName, BuildStageRow } from '../../../shared/types';

/** The stages in the order a build runs them. */
export const STAGE_ORDER: readonly BuildStageName[] = ['map', 'decisions', 'pages', 'system', 'history'];

export interface StageRows {
  /** Starts a stage; a stage that was running ends now. `total` when the units are known at the start. */
  start(name: BuildStageName, total?: number): void;
  /** A stage whose result is already stored: shown done at once, with no time. It does not end a stage that is running. */
  skip(name: BuildStageName): void;
  /** Sets the units done (and the total, when given) of a stage. */
  count(name: BuildStageName, done: number, total?: number): void;
  /** Topics planned, for the map row. Ignored when 0. */
  topics(n: number): void;
  /** Ends whatever is running. */
  end(): void;
  /** Removes every row that is still waiting: stages that were expected and never started. */
  dropWaiting(): void;
  /** Removes one row, running or not. */
  remove(name: BuildStageName): void;
  /** Expected stages and started stages, in stage order. */
  rows(): BuildStageRow[];
}

interface Entry {
  state: BuildStageRow['state'];
  startedAt?: number;
  ms?: number;
  done?: number;
  total?: number;
}

/** The rows of one build: pure bookkeeping, with the clock passed in. No Electron, no store. */
export function createStageRows(expected: BuildStageName[], now: () => number = Date.now): StageRows {
  const entries = new Map<BuildStageName, Entry>();
  for (const name of expected) entries.set(name, { state: 'waiting' });
  let running: BuildStageName | null = null;
  let topicCount = 0;

  const end = (): void => {
    if (running === null) return;
    const e = entries.get(running)!;
    e.ms = Math.max(0, now() - (e.startedAt ?? now()));
    e.state = 'done';
    delete e.startedAt;
    running = null;
  };

  return {
    start(name, total) {
      end();
      const e = entries.get(name) ?? { state: 'waiting' as const };
      e.state = 'running';
      e.startedAt = now();
      delete e.ms;
      if (total !== undefined) {
        e.total = total;
        e.done = 0;
      }
      entries.set(name, e);
      running = name;
    },
    skip(name) {
      const e = entries.get(name) ?? { state: 'waiting' as const };
      if (running === name) running = null;
      e.state = 'done';
      delete e.startedAt;
      delete e.ms;
      entries.set(name, e);
    },
    count(name, done, total) {
      const e = entries.get(name);
      if (!e) return;
      e.done = done;
      if (total !== undefined) e.total = total;
    },
    topics(n) {
      if (n > 0) topicCount = n;
    },
    end,
    dropWaiting() {
      for (const [name, e] of entries) if (e.state === 'waiting') entries.delete(name);
    },
    remove(name) {
      entries.delete(name);
      if (running === name) running = null;
    },
    rows() {
      const out: BuildStageRow[] = [];
      for (const name of STAGE_ORDER) {
        const e = entries.get(name);
        if (!e) continue;
        out.push({
          name,
          state: e.state,
          ...(e.state === 'running' && e.startedAt !== undefined ? { startedAt: e.startedAt } : {}),
          ...(e.state === 'done' && e.ms !== undefined ? { ms: e.ms } : {}),
          ...(e.done !== undefined ? { done: e.done } : {}),
          ...(e.total !== undefined ? { total: e.total } : {}),
          ...(name === 'map' && e.state === 'done' && topicCount > 0 ? { topics: topicCount } : {}),
        });
      }
      return out;
    },
  };
}
