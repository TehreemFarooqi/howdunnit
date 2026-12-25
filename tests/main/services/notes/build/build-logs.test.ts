// The two passes after the decisions are read log a failure by the error's name, never its text.
import { afterEach, expect, it, vi } from 'vitest';
import type * as DecisionMining from '../../../../../src/main/services/notes/decision-mining';
import type * as PageWhy from '../../../../../src/main/brain/understand/page-why';
const h = vi.hoisted(() => ({
  mine: null as null | (() => Promise<never>),
  why: null as null | (() => Promise<never>),
}));
vi.mock('../../../../../src/main/services/notes/decision-mining', async (orig) => {
  const real = await orig<typeof DecisionMining>();
  return {
    ...real,
    mineDecisions: (...a: Parameters<typeof real.mineDecisions>) => (h.mine ? h.mine() : real.mineDecisions(...a)),
  };
});
vi.mock('../../../../../src/main/brain/understand/page-why', async (orig) => {
  const real = await orig<typeof PageWhy>();
  return {
    ...real,
    rebuildWhySections: (...a: Parameters<typeof real.rebuildWhySections>) =>
      h.why ? h.why() : real.rebuildWhySections(...a),
  };
});
import { buildNotes } from '../../../../../src/main/services/notes/build/orchestrator';
import { buildDeps, newStore, seedMap } from '../../../../helpers/staged-agent';
import { guideAgent } from '../../../../helpers/guide-agent';
afterEach(() => {
  h.mine = null;
  h.why = null;
  vi.restoreAllMocks();
});

it.each([
  ['mine', '[notes] reading history failed: TypeError'],
  ['why', '[notes] rebuilding the why sections failed: TypeError'],
] as const)('a failed %s pass is logged by name', async (which, line) => {
  h[which] = () => Promise.reject(new TypeError('text that must not be logged'));
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const s = newStore();
  try {
    seedMap(s);
    await buildNotes(buildDeps(s, { run: guideAgent().run }));
    expect(error).toHaveBeenCalledWith(line);
  } finally {
    s.close();
  }
});
