import type { BuildStageName, BuildStageRow } from '../../../shared/types';

/** The stages in the order a build runs them. */
export const STAGE_ORDER: readonly BuildStageName[] = ['map', 'decisions', 'pages', 'files', 'history'];

export interface StageRows {
  /** Starts a stage, beside any that is running. `total` when the units are known at the start. */
  start(name: BuildStageName, total?: number): void;
  /** A stage whose result is already stored: shown done at once, with no time. */
  skip(name: BuildStageName): void;
  /** Sets the units done (and the total, when given) of a stage. */
  count(name: BuildStageName, done: number, total?: number): void;
  /** Topics planned, for the map row. Ignored when 0. */
  topics(n: number): void;
  /** Ends this stage if it is running, or everything that is running. */
  end(name?: BuildStageName): void;
  /** Removes every row that is still waiting: stages that were expected and never started. */
  dropWaiting(): void;
  /** Expected stages and started stages, in stage order. */
  rows(): BuildStageRow[];
}

interface Entry {
  state: BuildStageRow['state'];
  startedAt?: number;
  countedAt?: number;
  ms?: number;
  done?: number;
  total?: number;
}

/** The rows of one build: pure bookkeeping, with the clock passed in. No Electron, no store. */
export function createStageRows(expected: BuildStageName[], now: () => number = Date.now): StageRows {
  const entries = new Map<BuildStageName, Entry>();
  for (const name of expected) entries.set(name, { state: 'waiting' });
  let topicCount = 0;

  const end = (name?: BuildStageName): void => {
    for (const [n, e] of entries) {
      if (e.state !== 'running' || (name !== undefined && n !== name)) continue;
      e.ms = Math.max(0, now() - (e.startedAt ?? now()));
      e.state = 'done';
      delete e.startedAt;
    }
  };

  return {
    start(name, total) {
      const e = entries.get(name) ?? { state: 'waiting' as const };
      e.state = 'running';
      e.startedAt = now();
      delete e.ms;
      delete e.countedAt;
      if (total !== undefined) {
        e.total = total;
        e.done = 0;
      }
      entries.set(name, e);
    },
    skip(name) {
      const e = entries.get(name) ?? { state: 'waiting' as const };
      e.state = 'done';
      delete e.startedAt;
      delete e.ms;
      entries.set(name, e);
    },
    count(name, done, total) {
      const e = entries.get(name);
      if (!e) return;
      if (done > (e.done ?? 0)) e.countedAt = now();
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
    rows() {
      const out: BuildStageRow[] = [];
      for (const name of STAGE_ORDER) {
        const e = entries.get(name);
        if (!e) continue;
        out.push({
          name,
          state: e.state,
          ...(e.state === 'running' && e.startedAt !== undefined ? { startedAt: e.startedAt } : {}),
          ...(e.state === 'running' && e.countedAt !== undefined ? { countedAt: e.countedAt } : {}),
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
