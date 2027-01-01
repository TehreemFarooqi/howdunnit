import { afterEach, describe, expect, it, vi } from 'vitest';
import { MEETING_RUNNING } from '../../../../src/main/services/project/consent-text';
import type { MeetingEnded, NotesStatus, ProjectInfo, Settings } from '../../../../src/shared/types';

// There is no DOM here, so the hook runs outside React: `render` calls it and runs the effects whose dependencies changed.
const h = vi.hoisted(() => {
  const slots: unknown[] = [];
  let at = 0;
  let pending: (() => void)[] = [];
  const same = (a?: unknown[], b?: unknown[]): boolean => !!a && !!b && a.every((d, n) => Object.is(d, b[n]));
  function useState<T>(init: T) {
    const i = at++;
    if (!(i in slots)) slots[i] = init;
    const set = (next: T | ((prev: T) => T)): void => {
      slots[i] = typeof next === 'function' ? (next as (prev: T) => T)(slots[i] as T) : next;
    };
    return [slots[i] as T, set] as const;
  }
  return {
    useState,
    useReducer<S, A>(reducer: (s: S, a: A) => S, init: S) {
      const [state, set] = useState(init);
      return [state, (action: A) => set((prev) => reducer(prev, action))] as const;
    },
    useRef<T>(init: T) {
      return useState({ current: init })[0];
    },
    useCallback<T>(fn: T, deps: unknown[]): T {
      const i = at++;
      const before = slots[i] as { fn: T; deps: unknown[] } | undefined;
      if (before && same(before.deps, deps)) return before.fn;
      slots[i] = { fn, deps };
      return fn;
    },
    useEffect(fn: () => unknown, deps: unknown[]) {
      const i = at++;
      const before = slots[i] as { deps: unknown[]; off?: unknown } | undefined;
      if (before && same(before.deps, deps)) return;
      pending.push(() => {
        if (typeof before?.off === 'function') before.off();
        slots[i] = { deps, off: fn() };
      });
    },
    render<T>(hook: () => T): T {
      at = 0;
      const out = hook();
      for (const run of pending.splice(0)) run();
      return out;
    },
    reset() {
      for (const slot of slots) {
        const off = (slot as { off?: unknown } | undefined)?.off;
        if (typeof off === 'function') off();
      }
      slots.length = 0;
      pending = [];
    },
  };
});
vi.mock('react', () => ({
  useState: h.useState,
  useReducer: h.useReducer,
  useRef: h.useRef,
  useCallback: h.useCallback,
  useEffect: h.useEffect,
}));

import { useProjects } from '../../../../src/renderer/app/home/useProjects';

afterEach(() => {
  h.reset();
  vi.unstubAllGlobals();
});

const settle = (): Promise<unknown> => new Promise((done) => setTimeout(done, 0));

describe('useProjects and a meeting that ends', () => {
  it.each<[string, MeetingEnded]>([
    ['by End, with no message', { message: null }],
    ['with a reason', { message: 'The speech service disconnected, so the meeting ended.' }],
  ])('%s: the statuses read during the meeting are read again', async (_name, ended) => {
    let running = false;
    const project = (): ProjectInfo =>
      ({
        id: 'a',
        indexing: false,
        notes: { running: false, needs: null, blocked: running ? MEETING_RUNNING : null } as NotesStatus,
      }) as ProjectInfo & { notes: NotesStatus };
    const on: { settings?: (s: Settings) => void; ended?: (e: MeetingEnded) => void } = {};
    vi.stubGlobal('window', {
      howdunnit: {
        projectList: async () => [project()],
        onProjectProgress: () => () => undefined,
        onSettingsChanged: (cb: (s: Settings) => void) => {
          on.settings = cb;
          return () => undefined;
        },
        onMeetingEnded: (cb: (e: MeetingEnded) => void) => {
          on.ended = cb;
          return () => undefined;
        },
      },
    });
    vi.stubGlobal('document', { hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    const draw = async () => {
      await settle();
      return h.render(() => useProjects());
    };
    await draw();
    running = true;
    on.settings!({} as Settings); // a setting changed in the bar during the meeting
    expect((await draw()).notes.a.blocked).toBe(MEETING_RUNNING);
    running = false;
    on.ended?.(ended);
    expect((await draw()).notes.a.blocked).toBeNull();
  });
});
