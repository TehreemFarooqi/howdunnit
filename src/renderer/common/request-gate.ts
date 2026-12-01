/**
 * Drops replies to requests made before the last `invalidate()`. A settings field asks main for a model list or a connection test;
 * when the provider, its address, its key or its model changes before the reply arrives, the reply is about settings that are no
 * longer chosen, so it is not shown. A count, not a comparison of settings: A, then B, then A again still drops A's first reply.
 */
export function requestGate(): {
  invalidate(): void;
  guard<A extends unknown[]>(apply: (...args: A) => void): (...args: A) => void;
} {
  let generation = 0;
  return {
    invalidate: () => {
      generation++;
    },
    guard: (apply) => {
      const asked = generation;
      return (...args) => {
        if (asked === generation) apply(...args);
      };
    },
  };
}
