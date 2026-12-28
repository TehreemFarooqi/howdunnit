import { beforeEach, describe, expect, it, vi } from 'vitest';

interface Item {
  role?: string;
  label?: string;
  submenu?: Item[];
}

const h = vi.hoisted(() => ({ paid: false, os: 'darwin', menus: [] as unknown[] }));

vi.mock('electron', () => ({
  app: { isPackaged: true, setAppUserModelId: () => {}, whenReady: () => Promise.resolve() },
  Menu: {
    buildFromTemplate: (template: unknown) => template,
    setApplicationMenu: (menu: unknown) => h.menus.push(menu),
  },
}));
vi.mock('../../../src/shared/flavour', () => ({ accountAvailable: () => h.paid }));
vi.mock('../../../src/main/platform/host', () => ({ hostPlatform: () => h.os }));

async function menusAfterStart(): Promise<Item[][]> {
  const { applyAppIdentity } = await import('../../../src/main/platform/identity');
  applyAppIdentity();
  await Promise.resolve();
  return h.menus as Item[][];
}

describe('the app menu', () => {
  beforeEach(() => {
    h.menus.length = 0;
    h.paid = false;
    h.os = 'darwin';
  });

  it('names the product in the paid Mac app, and keeps the other menus', async () => {
    h.paid = true;
    const [menu, ...more] = await menusAfterStart();
    expect(more).toEqual([]);
    const [first, ...others] = menu!;
    const labelled = Object.fromEntries(first!.submenu!.filter((i) => i.label).map((i) => [i.role, i.label]));
    expect(labelled).toEqual({ about: 'About Howdunnit', hide: 'Hide Howdunnit', quit: 'Quit Howdunnit' });
    expect(first!.submenu!.map((i) => i.role).filter(Boolean)).toEqual([
      'about',
      'services',
      'hide',
      'hideOthers',
      'unhide',
      'quit',
    ]);
    expect(others.map((i) => i.role)).toEqual(['fileMenu', 'editMenu', 'viewMenu', 'windowMenu']);
  });

  it.each([
    ['the free app on a Mac', false, 'darwin'],
    ['the paid app on Windows', true, 'win32'],
    ['the paid app on Linux', true, 'linux'],
  ])("leaves Electron's menu alone in %s", async (_what, paid, os) => {
    h.paid = paid;
    h.os = os;
    expect(await menusAfterStart()).toEqual([]);
  });
});
