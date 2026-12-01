import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ win: null as null | { isDestroyed(): boolean; webContents: { id: number } } }));
vi.mock('../../../src/main/windows/overlay', () => ({ getOverlay: () => h.win }));

describe("the bar's id and whether it exists", () => {
  it('give the id of a live bar, and null and false when there is none or it is destroyed', async () => {
    const { barExists, overlayWebContentsId } = await import('../../../src/main/windows/overlay-id');
    h.win = null;
    expect([overlayWebContentsId(), barExists()]).toEqual([null, false]);
    h.win = { isDestroyed: () => true, webContents: { id: 4 } };
    expect([overlayWebContentsId(), barExists()]).toEqual([null, false]);
    h.win = { isDestroyed: () => false, webContents: { id: 4 } };
    expect([overlayWebContentsId(), barExists()]).toEqual([4, true]);
  });
});
