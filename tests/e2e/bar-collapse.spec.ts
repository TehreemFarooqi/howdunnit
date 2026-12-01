// The meeting bar collapses to a tile and comes back. Same gate as the meeting spec: the fake speech service and the fake provider
// (HOWDUNNIT_E2E=1, an unpackaged build only), every meeting started from the card and the screen. What a real screen share
// shows, and a real shortcut press with another program holding the key, are manual checks.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { IPC } from '../../src/shared/ipc-channels';
import {
  barCount,
  barState,
  bootMeetingApp,
  built,
  expectMeetingOver,
  onBarWindow,
  sendAnswerShortcut,
  speakOneTurn,
  startMeeting,
  workArea,
  pressEnd,
} from './helpers';

const TILE = { width: 132, height: 44 };
const COLLAPSE_KEY = 'CommandOrControl+Shift+\\';

/** The window's size, with a pixel or two of slack on a display scaled above 100% (Windows reports a non-resizable window a little larger there). */
async function expectSize(app: ElectronApplication, want: { width: number; height?: number }): Promise<void> {
  const scale = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().scaleFactor);
  const slack = scale > 1 ? 2 : 0;
  await expect
    .poll(
      async () => {
        const b = (await barState(app))!.bounds;
        const okW = b.width >= want.width && b.width <= want.width + slack;
        const okH = want.height === undefined || (b.height >= want.height && b.height <= want.height + slack);
        return okW && okH;
      },
      { timeout: 10_000, message: `the bar window is ${want.width} by ${want.height ?? 'its content height'}` },
    )
    .toBe(true);
}

const keyRegistered = (app: ElectronApplication): Promise<boolean> =>
  app.evaluate(({ globalShortcut }, key) => globalShortcut.isRegistered(key), COLLAPSE_KEY);

/** Sends the collapse shortcut's event to the bar, as main does when the key is pressed. */
const pressCollapseKey = (app: ElectronApplication): Promise<void> => sendAnswerShortcut(app, IPC.evToggleCollapse);

test.describe('the bar collapses to a tile', () => {
  test.skip(!built && !process.env.CI, 'run `npm run build` first');
  test.beforeAll(() => {
    if (!built && process.env.CI) throw new Error('out/main/index.js is missing: run `npm run build` before test:e2e');
  });

  test('collapse, expand, collapse again; an answer brings the bar back; the key lives only while the bar does', async () => {
    test.setTimeout(240_000);
    const { app, main, cleanup } = await bootMeetingApp('silent');
    try {
      expect(await keyRegistered(app)).toBe(false); // no bar: the key is nobody's but whoever has it

      const bar = await startMeeting(app, main);
      expect(await keyRegistered(app)).toBe(true);
      await speakOneTurn(bar); // exactly the first scripted turn, for the answer later
      await expect(bar.getByTestId('turn').first()).toContainText('Where do we claim jobs from the queue?', {
        timeout: 30_000,
      });

      await test.step('the button collapses the bar to the tile where it was, still on top and visible', async () => {
        const first = (await barState(app))!;
        await expect(bar.getByTestId('bar-collapse')).toHaveAttribute('aria-label', 'Collapse the bar');
        await bar.getByTestId('bar-collapse').click();
        await expect(bar.getByTestId('bar-tile')).toBeVisible();
        // The synthetic PC audio is being captured, so the tile carries the listening dot and its name says so.
        await expect(bar.getByTestId('bar-tile')).toHaveAccessibleName('Show the meeting bar. Listening.');
        await expect(bar.getByTestId('bar-tile').getByTestId('bar-live')).toBeVisible();
        await expect(bar.getByTestId('meeting-stop')).toHaveCount(0); // the meeting cannot be ended from the tile
        await expectSize(app, TILE);
        const tile = (await barState(app))!;
        expect(tile).toMatchObject({
          visible: true,
          alwaysOnTop: true,
          minimized: false,
          minimizable: false,
          focusable: false,
        });
        expect([tile.bounds.x, tile.bounds.y]).toEqual([first.bounds.x, first.bounds.y]);
      });

      await test.step('pressing the tile brings the bar back at the same place with the stored width', async () => {
        await bar.getByTestId('bar-tile').click();
        await expect(bar.getByTestId('meeting-stop')).toBeVisible();
        await expectSize(app, { width: 860 });
        const back = (await barState(app))!;
        const scale = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().scaleFactor);
        expect(back.bounds.width).toBeLessThanOrEqual(scale > 1 ? 862 : 860);
        expect(back.bounds.height).toBeGreaterThan(TILE.height + 20);
        expect(back).toMatchObject({ alwaysOnTop: true, visible: true });
      });

      await test.step('the key collapses and expands, and quick presses end in the state of the last one', async () => {
        const start = (await barState(app))!.bounds;
        await pressCollapseKey(app);
        await expect(bar.getByTestId('bar-tile')).toBeVisible();
        await expectSize(app, TILE);
        await pressCollapseKey(app);
        await expect(bar.getByTestId('meeting-stop')).toBeVisible();
        await expectSize(app, { width: 860 });
        // Five presses sent without waiting between them: what is seen in between is not asserted, only the state after the last (collapsed).
        for (let i = 0; i < 5; i++) await pressCollapseKey(app);
        await expect(bar.getByTestId('bar-tile')).toBeVisible();
        await expect(bar.getByTestId('meeting-stop')).toHaveCount(0);
        await expectSize(app, TILE);
        await pressCollapseKey(app); // one more: expanded again
        await expect(bar.getByTestId('meeting-stop')).toBeVisible();
        await expectSize(app, { width: 860 });
        // The bar is where it was and as big as it was: polled until equal, not read once.
        await expect
          .poll(
            async () => {
              const end = (await barState(app))!.bounds;
              return [end.x, end.y, end.width, end.height];
            },
            { timeout: 10_000, message: 'the bar is back at the bounds it had before the presses' },
          )
          .toEqual([start.x, start.y, start.width, start.height]);
      });

      await test.step('collapsed, an answer starts: the bar comes back at once with the answer card, at the size its content needs', async () => {
        await bar.getByTestId('bar-collapse').click();
        await expectSize(app, TILE);
        await sendAnswerShortcut(app, IPC.evForceAnswer);
        await expect(bar.getByTestId('answer-card')).toBeVisible({ timeout: 30_000 });
        await expect(bar.getByTestId('answer-text')).toBeVisible({ timeout: 30_000 });
        await expect(bar.getByTestId('bar-tile')).toHaveCount(0);
        await expectSize(app, { width: 860 });
        // References stream in after the first text; once one is shown the window's height is the content's height (up to 70% of the work area).
        await expect(bar.getByTestId('source-file').first()).toBeVisible({ timeout: 30_000 });
        const cap = Math.floor((7 * (await workArea(app)).height) / 10);
        await expect
          .poll(
            async () => {
              const h = (await barState(app))!.bounds.height;
              const content = await bar.evaluate(() =>
                Math.ceil(document.querySelector('.bar-root')!.getBoundingClientRect().height),
              );
              return Math.abs(h - Math.min(content, cap)) <= 2;
            },
            { timeout: 10_000 },
          )
          .toBe(true);
        expect((await barState(app))!.bounds.height).toBeGreaterThan(130);
      });

      await test.step('End on the bar ends the meeting and gives the key back', async () => {
        await pressEnd(bar);
        await expectMeetingOver(app, main);
        expect(await barCount(app)).toBe(0);
        expect(await keyRegistered(app)).toBe(false);
      });
    } finally {
      await app.close();
      cleanup();
    }
  });

  test('a bar dragged mostly off the screen collapses to a tile that is on the screen, and expands to a bar that is too', async () => {
    test.setTimeout(120_000);
    const { app, main, cleanup } = await bootMeetingApp('silent');
    try {
      const bar: Page = await startMeeting(app, main);
      const area = await workArea(app);
      const scale = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().scaleFactor);
      const slack = scale > 1 ? 2 : 0;
      const whollyOnScreen = async (): Promise<boolean> => {
        const b = (await barState(app))!.bounds;
        return (
          b.x >= area.x &&
          b.y >= area.y &&
          b.x + b.width <= area.x + area.width + slack &&
          b.y + b.height <= area.y + area.height + slack
        );
      };
      // The user drags the bar so that its left edge is far off the screen: most of it is still visible.
      await onBarWindow(app, (win) => win.setPosition(-500, 40));
      await expect.poll(async () => (await barState(app))!.bounds.x, { timeout: 10_000 }).toBeLessThan(-400);
      await bar.getByTestId('bar-collapse').click();
      await expect(bar.getByTestId('bar-tile')).toBeVisible();
      await expectSize(app, TILE);
      await expect
        .poll(whollyOnScreen, { timeout: 10_000, message: 'the tile is wholly inside the primary work area' })
        .toBe(true);
      expect(await barState(app)).toMatchObject({ visible: true, alwaysOnTop: true, minimized: false });
      // Back: the bar returns to where it was, moved on to the screen.
      await bar.getByTestId('bar-tile').click();
      await expect(bar.getByTestId('meeting-stop')).toBeVisible();
      await expectSize(app, { width: 860 });
      await expect
        .poll(whollyOnScreen, { timeout: 10_000, message: 'the bar is wholly inside the primary work area' })
        .toBe(true);
      expect((await barState(app))!.bounds.y).toBe(40);
      await pressEnd(bar);
      await expectMeetingOver(app, main);
    } finally {
      await app.close();
      cleanup();
    }
  });

  test('the meter on the tile keeps moving with the audio while only the tile is drawn', async () => {
    test.setTimeout(180_000);
    const { app, main, cleanup } = await bootMeetingApp('synthetic');
    try {
      const bar = await startMeeting(app, main);
      await bar.getByTestId('bar-collapse').click();
      await expectSize(app, TILE);
      // The tone is loud, so the level the page computes from the captured audio goes above zero while only the tile is drawn.
      await expect
        .poll(async () => Number(await bar.getByTestId('bar-level').getAttribute('data-level')), { timeout: 30_000 })
        .toBeGreaterThan(0);
      await expect(bar.getByTestId('meeting-stop')).toHaveCount(0);
      await bar.getByTestId('bar-tile').click();
      await expect(bar.getByTestId('meeting-stop')).toBeVisible();
      await expectSize(app, { width: 860 });
      await pressEnd(bar);
      await expectMeetingOver(app, main);
    } finally {
      await app.close();
      cleanup();
    }
  });

  test('the main window cannot collapse the bar', async () => {
    test.setTimeout(120_000);
    const { app, main, cleanup } = await bootMeetingApp('silent');
    try {
      const bar: Page = await startMeeting(app, main);
      const refused = await main.evaluate(() =>
        window.howdunnit.overlayCollapse(true).then(
          () => 'collapsed',
          (e: Error) => e.message,
        ),
      );
      expect(refused).toContain('Not available from this window.');
      await expect(bar.getByTestId('meeting-stop')).toBeVisible();
      await expectSize(app, { width: 860 });
      await bar.getByTestId('bar-collapse').click();
      await expectSize(app, TILE);
      await bar.getByTestId('bar-tile').click();
      await expectSize(app, { width: 860 });
    } finally {
      await app.close();
      cleanup();
    }
  });
});
