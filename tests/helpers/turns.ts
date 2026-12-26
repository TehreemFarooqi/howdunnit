import { vi } from 'vitest';

/** How often the event loop is given back while `work` runs, when each look at the clock finds `ms` more gone by. */
export async function turns(work: () => unknown, ms = 10): Promise<number> {
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += ms));
  let count = 0;
  let going = true;
  const tick = (): void => {
    if (!going) return;
    count++;
    setImmediate(tick);
  };
  setImmediate(tick);
  try {
    await work();
  } finally {
    going = false;
    clock.mockRestore();
  }
  return count;
}
