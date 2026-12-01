import { describe, expect, it } from 'vitest';
import { priorityOrder } from '../../../../src/main/brain/index/rank';

const link = (uses: Record<string, string[]>): Map<string, { uses: string[]; usedBy: string[] }> => {
  const m = new Map<string, { uses: string[]; usedBy: string[] }>();
  for (const [f, us] of Object.entries(uses)) {
    m.set(f, { uses: us, usedBy: m.get(f)?.usedBy ?? [] });
    for (const u of us) m.set(u, { uses: m.get(u)?.uses ?? [], usedBy: [...(m.get(u)?.usedBy ?? []), f] });
  }
  return m;
};

describe('priorityOrder', () => {
  it('puts a widely imported module before files nothing imports', () => {
    const files = ['a.py', 'b.py', 'c.py', 'core.py'];
    const order = priorityOrder(files, link({ 'a.py': ['core.py'], 'b.py': ['core.py'], 'c.py': ['core.py'] }));
    expect(order[0]).toBe('core.py');
  });

  it('ranks entry points, config and top-level docs above plain leaf files', () => {
    const files = ['lib/x.py', 'main.py', 'settings.py', 'README.md'];
    const order = priorityOrder(files, link({}));
    expect(order.slice(0, 3).sort()).toEqual(['README.md', 'main.py', 'settings.py']);
    expect(order[3]).toBe('lib/x.py');
  });

  it('ranks tests below the code they test', () => {
    const files = ['tests/test_app.py', 'app_util.py'];
    expect(priorityOrder(files, link({}))).toEqual(['app_util.py', 'tests/test_app.py']);
  });

  it('returns every file exactly once', () => {
    const files = ['a', 'b', 'c'];
    expect(priorityOrder(files, link({})).sort()).toEqual(files);
  });
});
