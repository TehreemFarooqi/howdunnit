import { beforeEach, describe, expect, it, vi } from 'vitest';

interface Item {
  role?: string;
  label?: string;
  submenu?: Item[];
}

const h = vi.hoisted(() => ({ paid: false, packaged: true, os: 'darwin', menus: [] as unknown[] }));

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return h.packaged;
    },
    setAppUserModelId: () => {},
    whenReady: () => Promise.resolve(),
  },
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
    h.packaged = true;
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
    expect(others.map((i) => i.role ?? i.label)).toEqual(['fileMenu', 'editMenu', 'View', 'windowMenu']);
  });

  const viewRoles = (menu: Item[]): (string | undefined)[] =>
    menu
      .find((i) => i.label === 'View')!
      .submenu!.map((i) => i.role)
      .filter(Boolean);

  it.each([
    ['free', false],
    ['paid', true],
  ])('offers no reload and no developer tools in the packed %s Mac app', async (_what, paid) => {
    h.paid = paid;
    const [menu] = await menusAfterStart();
    expect(viewRoles(menu!)).toEqual(['resetZoom', 'zoomIn', 'zoomOut', 'togglefullscreen']);
    expect(menu!.map((i) => i.role ?? i.label).slice(1)).toEqual(['fileMenu', 'editMenu', 'View', 'windowMenu']);
  });

  it('keeps Electron’s view menu in the paid Mac app run from the repository', async () => {
    h.paid = true;
    h.packaged = false;
    const [menu] = await menusAfterStart();
    expect(menu!.map((i) => i.role)).toContain('viewMenu');
  });

  it.each([
    ['the free app run from the repository on a Mac', false, false, 'darwin'],
    ['the paid app on Windows', true, true, 'win32'],
    ['the paid app on Linux', true, true, 'linux'],
  ])("leaves Electron's menu alone in %s", async (_what, paid, packaged, os) => {
    h.paid = paid;
    h.packaged = packaged;
    h.os = os;
    expect(await menusAfterStart()).toEqual([]);
  });
});
