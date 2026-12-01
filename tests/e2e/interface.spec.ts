// How the interface behaves on the built app:
// - Start meeting on any prepared project starts the meeting for that project, not for the one that happened to be active.
// - With no usable answers key, one banner says so, every card greys out what needs a key, and Open Settings goes to the key.
// - Every view has at most one thing that scrolls, and the page itself never does.
// - Connect new project is a button on Home, and no page can switch the project's consent.
// The fake provider and fake speech service stand in for the network, as in the other specs. The colours test measures text colours in both themes.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseColour, ratio } from '../helpers/contrast';
import { createFixtureProject } from '../helpers/fixture-project';
import {
  agreeAndListen,
  bootMeetingApp,
  built,
  connectProjects,
  createEmptyishProject,
  createSecondProject,
  expectMeetingOver,
  launchApp,
  mainPage,
  openStartScreen,
  reopenHome,
  resizeMain,
  scrollers,
  showAsk,
  showProject,
  type ProjectToConnect,
  pressEnd,
  removeTempDir,
  startMeeting,
} from './helpers';
import { tempDir } from '../helpers/temp';

const QUESTION = 'Give me an overview of the project';

/** A folder of throwaway projects for one test; removed in `finally`. */
function workspace(prefix: string): { base: string; userData: string; cleanup: () => void } {
  const base = tempDir(prefix);
  const userData = join(base, 'userData');
  mkdirSync(userData, { recursive: true });
  return {
    base,
    userData,
    cleanup: () => {
      try {
        removeTempDir(base);
      } catch {
        // left for the system's temp clean-up
      }
    },
  };
}

/** The id of the project the settings hold as active, read through the page's own bridge. */
const activeId = (main: Page): Promise<string | null> =>
  main.evaluate(() => window.howdunnit.settingsGet().then((s) => s.activeProjectId));

/** Home's card for the project with this folder name. */
const cardOf = (main: Page, name: string) => main.getByTestId('project-card').filter({ hasText: name });

/** Start meeting on a card, the screen that follows naming the project, then the screen's own button; returns the bar, listening. */
async function startFromCard(app: ElectronApplication, main: Page, name: string): Promise<Page> {
  await showProject(main);
  await cardOf(main, name).getByTestId('start-meeting').click();
  await expect(main.getByTestId('meeting-start')).toContainText(name, { timeout: 30_000 }); // the screen names the project the meeting is for
  await expect(main.getByTestId('meeting-agree')).toBeEnabled({ timeout: 30_000 });
  return agreeAndListen(app, main);
}

/** Types the question in the bar and returns the answer's text and the reference line, once the answer has its reference. */
async function askInBar(bar: Page): Promise<{ answer: string; reference: string }> {
  await bar.getByTestId('ask-open').click();
  await bar.getByTestId('ask-input').fill(QUESTION);
  await bar.getByTestId('ask-submit').click();
  await expect(bar.getByTestId('source-file').first()).toBeVisible({ timeout: 30_000 });
  await expect(bar.getByTestId('answer-text')).toContainText('Fake answer from', { timeout: 30_000 });
  return {
    answer: await bar.getByTestId('answer-text').innerText(),
    reference: await bar.getByTestId('answer-sources').innerText(),
  };
}

test.describe('interface feedback', () => {
  test.skip(!built && !process.env.CI, 'run `npm run build` first');
  test.beforeAll(() => {
    if (!built && process.env.CI) throw new Error('out/main/index.js is missing: run `npm run build` before test:e2e');
  });

  test('Start meeting on a card starts the meeting for that project, whichever is active', async () => {
    test.setTimeout(240_000);
    const ws = workspace('howdunnit-e2e-two-');
    const fx = createFixtureProject(join(ws.base, 'fixture'));
    const second = createSecondProject(join(ws.base, 'second'), 'ledger service');
    const projects: ProjectToConnect[] = [
      { path: fx.project, name: 'howdunnit billing sample', read: true },
      { path: second, name: 'ledger service', read: true }, // connected last, so it is the active one at the start
    ];
    await connectProjects(ws.userData, fx.claudeDir, projects);
    const app = await launchApp(ws.userData, {
      HOWDUNNIT_E2E: '1',
      HOWDUNNIT_E2E_AUDIO: 'silent',
      CLAUDE_CONFIG_DIR: fx.claudeDir,
    });
    try {
      const main = await mainPage(app);
      await showProject(main);
      await expect(main.getByTestId('project-card')).toHaveCount(2);
      const ids = await main.evaluate(() =>
        window.howdunnit.projectList().then((l) => Object.fromEntries(l.map((p) => [p.name, p.id]))),
      );
      expect(Object.keys(ids).sort()).toEqual(['howdunnit billing sample', 'ledger service']);
      // One Start meeting per card.
      await expect(main.getByTestId('start-meeting')).toHaveCount(2);
      expect(await activeId(main)).toBe(ids['ledger service']);

      // The project that is NOT active: the screen names it, and the meeting is about it.
      let bar = await startFromCard(app, main, 'howdunnit billing sample');
      expect(await activeId(main)).toBe(ids['howdunnit billing sample']);
      let said = await askInBar(bar);
      expect(said.answer).toContain('howdunnit billing sample');
      expect(said.reference).toContain('src/queue.ts');
      await pressEnd(bar);
      await expectMeetingOver(app, main);

      // And back the other way: now the other one is the one that is not active.
      bar = await startFromCard(app, main, 'ledger service');
      expect(await activeId(main)).toBe(ids['ledger service']);
      said = await askInBar(bar);
      expect(said.answer).toContain('ledger service');
      // The ledger project has no src/queue.ts: the files listed are its own.
      expect(said.reference).toMatch(/src\//);
      expect(said.reference).not.toContain('src/queue.ts');
      expect(said.answer).not.toContain('howdunnit billing sample');
      await pressEnd(bar);
      await expectMeetingOver(app, main);
    } finally {
      await app.close();
      ws.cleanup();
    }
  });

  test('with no answers key one banner says so, every card greys out what needs a key, and Open Settings goes to the key', async () => {
    test.setTimeout(240_000);
    const ws = workspace('howdunnit-e2e-nokey-banner-');
    const fx = createFixtureProject(join(ws.base, 'fixture'));
    const second = createSecondProject(join(ws.base, 'second'), 'ledger service');
    await connectProjects(ws.userData, fx.claudeDir, [
      { path: fx.project, name: 'howdunnit billing sample', read: true },
      { path: second, name: 'ledger service', read: true },
    ]);
    // Again without the test gate: the real provider is chosen, and no key is stored for it.
    const app = await launchApp(ws.userData, { CLAUDE_CONFIG_DIR: fx.claudeDir });
    try {
      const main = await mainPage(app);
      await main.evaluate(() => window.howdunnit.settingsSet({ setupDone: true, llm: { provider: 'anthropic' } }));
      expect((await main.evaluate(() => window.howdunnit.secretsStatus())).anthropic).toBe(false);
      await reopenHome(main); // Home reads the provider when it opens
      await expect(main.getByTestId('project-card')).toHaveCount(2);

      // One banner for the whole page, with its button; the provider's name is the part the code inserts.
      await expect(main.getByTestId('key-missing')).toHaveCount(1);
      await expect(main.getByTestId('key-missing')).toContainText('Anthropic');
      await expect(main.getByTestId('open-settings-key')).toBeEnabled();

      // Every card says so, and what needs a key is disabled on every one of them.
      for (const name of ['howdunnit billing sample', 'ledger service']) {
        const card = cardOf(main, name);
        await expect(card.getByTestId('card-key-missing')).toBeVisible();
        await expect(card.getByTestId('start-meeting')).toBeDisabled();
        await expect(card.getByTestId('ask-project-link')).toBeDisabled();
        // Both projects are prepared in full, so the card's fix is not "Prepare project": it is the one that keeps the project notes current.
        // A provider that differs from the one used when the project was prepared does not block it: the agreement names no provider.
        const fix = card.getByRole('button', { name: 'Catch up on changes', exact: true });
        await expect(fix).toHaveCount(1);
        await expect(fix).toBeDisabled();
      }
      // What needs no key stays: the menu opens and offers What was read.
      await cardOf(main, 'howdunnit billing sample').getByTestId('card-menu').click();
      await expect(main.getByTestId('menu-coverage')).toBeEnabled();
      await main.getByTestId('card-menu').first().click();

      // Open Settings lands on Settings, on the Answers section.
      await main.getByTestId('open-settings-key').click();
      await expect(main.getByTestId('settings-view')).toBeVisible();
      await expect(main.getByTestId('settings-answers')).toBeVisible();
      await expect(main.getByTestId('key-input-anthropic')).toBeVisible();
    } finally {
      await app.close();
      ws.cleanup();
    }
  });

  test('Home, Ask and Settings each have at most one scrolling element, and Home with many projects has exactly one', async () => {
    test.setTimeout(300_000);
    const ws = workspace('howdunnit-e2e-scroll-');
    const fx = createFixtureProject(join(ws.base, 'fixture'));
    const names = ['howdunnit billing sample', 'ledger one', 'ledger two', 'ledger three', 'ledger four'];
    const projects: ProjectToConnect[] = [
      { path: fx.project, name: names[0]!, read: true },
      ...names.slice(1).map((name) => ({ path: createEmptyishProject(join(ws.base, name), name), name, read: false })),
    ];
    await connectProjects(ws.userData, fx.claudeDir, projects);
    const app = await launchApp(ws.userData, { HOWDUNNIT_E2E: '1', CLAUDE_CONFIG_DIR: fx.claudeDir });
    try {
      const main = await mainPage(app);
      await showProject(main);
      await expect(main.getByTestId('project-card')).toHaveCount(names.length);

      const home = async (): Promise<void> => {
        await showProject(main);
        await expect(main.getByTestId('home')).toBeVisible();
      };
      await test.step('Home at the default size', async () => {
        await home();
        // The cards run past the window, so one thing scrolls, and only one.
        await expect.poll(() => scrollers(main), { timeout: 10_000 }).toHaveLength(1);
      });
      await test.step('Home at the minimum size', async () => {
        await resizeMain(app, main, 760, 560);
        await expect.poll(() => scrollers(main), { timeout: 10_000 }).toHaveLength(1);
      });
      await test.step('Ask at the minimum size, with a long answer', async () => {
        await showAsk(main);
        // The fake provider answers an unknown question by repeating it, so a long question makes a long answer.
        const long = `What colour is the kettle in ${'the far corner of the old Lisbon office '.repeat(40)}?`;
        await main.getByTestId('ask-input').fill(long);
        await main.getByTestId('ask-submit').click();
        await expect(main.getByTestId('not-found')).toContainText('Lisbon', { timeout: 30_000 });
        await expect(main.getByTestId('ask-cancel')).toHaveCount(0);
        await expect.poll(() => scrollers(main), { timeout: 10_000 }).toHaveLength(1);
      });
      await test.step('Settings at the minimum size', async () => {
        await main.getByTestId('open-settings').click();
        await expect(main.getByTestId('settings-view')).toBeVisible();
        for (const section of ['answers', 'transcription', 'appearance', 'meetings', 'meeting-bar']) {
          await main.getByTestId(`settings-nav-${section}`).click();
          await expect
            .poll(async () => (await scrollers(main)).length, {
              message: `settings section ${section}`,
              timeout: 10_000,
            })
            .toBeLessThanOrEqual(1);
        }
      });
    } finally {
      await app.close();
      ws.cleanup();
    }
  });

  // Modelled on the scroll test above (resizeMain, scrollers), on the setup steps of onboarding.spec.ts and on openStartScreen from meeting-flow.spec.ts.
  test('Setup and the before-you-start screen each have at most one scrolling element, and the page itself does not scroll', async () => {
    test.setTimeout(240_000);
    const ws = workspace('howdunnit-e2e-scroll-setup-');
    const app = await launchApp(ws.userData, { HOWDUNNIT_E2E: '1' });
    const expectOneScroller = async (page: Page, what: string): Promise<void> => {
      await expect
        .poll(
          async () => {
            const found = await scrollers(page);
            return found.length <= 1 && !found.includes('html');
          },
          { message: `${what}: at most one scrolling element and the page does not scroll`, timeout: 10_000 },
        )
        .toBe(true);
    };
    try {
      const main = await mainPage(app);
      await expect(main.getByTestId('setup')).toBeVisible();
      for (const [width, height] of [
        [980, 700],
        [760, 560],
      ] as const) {
        await resizeMain(app, main, width, height);
        await expectOneScroller(main, `Setup, answers step, ${width} by ${height}`);
      }
      await main.getByTestId('llm-provider').selectOption('fake');
      await main.getByTestId('llm-model').fill('claude-sonnet-5-5');
      await main.getByTestId('llm-model').press('Enter');
      await main.getByTestId('llm-test').click();
      await expect(main.getByTestId('verify-result')).toHaveAttribute('data-ok', 'true');
      await main.getByTestId('setup-next').click();
      await expect(main.getByTestId('stt-provider')).toBeVisible();
      await expectOneScroller(main, 'Setup, transcription step, 760 by 560');
    } finally {
      await app.close();
      ws.cleanup();
    }

    const meeting = await bootMeetingApp('silent', 'howdunnit-e2e-scroll-start-');
    try {
      const { app: mApp, main } = meeting;
      await openStartScreen(main);
      for (const [width, height] of [
        [980, 700],
        [760, 560],
      ] as const) {
        await resizeMain(mApp, main, width, height);
        await expectOneScroller(main, `before-you-start screen, ${width} by ${height}`);
      }
    } finally {
      await meeting.app.close();
      meeting.cleanup();
    }
  });

  test('the Ask view is shown only on its own screen, and stays out of sight (but alive) on Home', async () => {
    test.setTimeout(120_000);
    const { app, main, cleanup } = await bootMeetingApp('silent', 'howdunnit-e2e-askhidden-');
    try {
      await expect(main.getByTestId('ask-view')).toHaveCount(0); // not opened yet
      await showAsk(main);
      await expect(main.getByTestId('ask-view')).toBeVisible();
      await expect(main.getByTestId('ask-input')).toBeVisible();
      await showProject(main);
      // It stays mounted so an answer being written carries on, but it takes no room and shows nothing.
      await expect(main.getByTestId('ask-view')).toHaveCount(1);
      await expect(main.getByTestId('ask-view')).toBeHidden();
      await expect(main.getByTestId('ask-input')).toBeHidden();
      await expect(main.getByTestId('project-card').first()).toBeVisible();
      await showAsk(main);
      await expect(main.getByTestId('ask-view')).toBeVisible();
    } finally {
      await app.close();
      cleanup();
    }
  });

  test('an error carrying a long unbroken path stays inside the window instead of being clipped or pushing the page wider', async () => {
    test.setTimeout(120_000);
    const ws = workspace('howdunnit-e2e-longerror-');
    const app = await launchApp(ws.userData, { HOWDUNNIT_E2E: '1' });
    try {
      const main = await mainPage(app);
      await main.evaluate(() =>
        window.howdunnit.settingsSet({ setupDone: true, llm: { provider: 'fake', model: 'fake-model' } }),
      );
      await resizeMain(app, main, 760, 560);
      // Connecting fails in main with a message that names a folder far deeper than the window is wide.
      const longPath = 'C:\\Users\\someone\\' + 'projectfolder'.repeat(30) + '-end';
      await app.evaluate(({ ipcMain }, message) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, () => never> })._invokeHandlers;
        if (!handlers.has('project:pick')) throw new Error('no handler for project:pick');
        handlers.set('project:pick', () => {
          throw new Error(message);
        });
      }, `Cannot read ${longPath}`);
      await main.getByTestId('connect-project').click();
      const error = main.getByTestId('connect-error');
      await expect(error).toContainText('projectfolder-end');
      const fit = await error.evaluate((el) => ({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        right: el.getBoundingClientRect().right,
        left: el.getBoundingClientRect().left,
        window: window.innerWidth,
        pageScroll: document.documentElement.scrollWidth,
      }));
      expect(fit.scrollWidth, 'nothing of the message sticks out of its own box').toBeLessThanOrEqual(fit.clientWidth);
      expect(fit.left).toBeGreaterThanOrEqual(0);
      expect(fit.right).toBeLessThanOrEqual(fit.window);
      expect(fit.pageScroll, 'the page itself does not grow sideways').toBeLessThanOrEqual(fit.window);
    } finally {
      await app.close();
      ws.cleanup();
    }
  });

  // The colours the design system promises, read from what the browser draws: nothing here parses a stylesheet.
  test('error text is readable, a disabled control looks disabled, the bar page is see-through', async () => {
    test.setTimeout(240_000);
    const { app, main, cleanup } = await bootMeetingApp('silent', 'howdunnit-e2e-colours-');
    const GROUNDS = ['--ground', '--ground-sunken', '--surface', '--surface-raised'];
    try {
      for (const theme of ['dark', 'light'] as const) {
        await main.evaluate((t) => window.howdunnit.settingsSet({ appearance: { theme: t } }), theme);
        await expect
          .poll(() => main.evaluate(() => document.documentElement.getAttribute('data-theme') ?? 'dark'))
          .toBe(theme);
        const drawn = await main.evaluate((grounds) => {
          const probe = (html: string): HTMLElement => {
            const host = document.createElement('div');
            host.innerHTML = html;
            document.body.append(host);
            return host.firstElementChild as HTMLElement;
          };
          const error = probe('<p class="hd-error">An error</p>');
          const button = probe('<button class="hd-btn hd-btn--primary" disabled>Disabled</button>');
          const toggle = probe(
            '<button class="hd-switch" role="switch" aria-checked="false" aria-disabled="true"></button>',
          );
          const root = getComputedStyle(document.documentElement);
          const out = {
            error: getComputedStyle(error).color,
            buttonLabel: getComputedStyle(button).color,
            buttonFill: getComputedStyle(button).backgroundColor,
            buttonCursor: getComputedStyle(button).cursor,
            switchOpacity: Number(getComputedStyle(toggle).opacity),
            switchCursor: getComputedStyle(toggle).cursor,
            grounds: Object.fromEntries(grounds.map((g) => [g, root.getPropertyValue(g).trim()])),
          };
          for (const el of [error, button, toggle]) el.parentElement?.remove();
          return out;
        }, GROUNDS);

        expect(drawn.switchOpacity, `${theme}: a disabled switch is dimmed`).toBeLessThan(1);
        expect(drawn.switchCursor, `${theme}: a disabled switch is not pressable`).toBe('not-allowed');
        expect(drawn.buttonCursor, `${theme}: a disabled button is not pressable`).toBe('not-allowed');
        expect(parseColour(drawn.buttonFill)?.alpha, `${theme}: a disabled primary button has no fill`).toBe(0);
        const grounds = GROUNDS.map((g) => {
          const hex = drawn.grounds[g]!;
          expect(hex, `${theme} ${g}`).toMatch(/^#[0-9a-f]{6}$/);
          return { name: g, rgb: [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) };
        });
        for (const [what, css] of [
          ['error text', drawn.error],
          ['a disabled button label', drawn.buttonLabel],
        ] as const) {
          const colour = parseColour(css);
          expect(colour, `${theme} ${what}: ${css}`).not.toBeNull();
          for (const g of grounds)
            expect(ratio(colour!.rgb, g.rgb), `${theme} ${what} on ${g.name}`).toBeGreaterThanOrEqual(4.5);
        }
      }

      // The bar draws over other windows, so its page has no ground of its own.
      const bar = await startMeeting(app, main);
      const bars = await bar.evaluate(() =>
        [document.documentElement, document.body].map((el) => getComputedStyle(el).backgroundColor),
      );
      for (const css of bars) expect(parseColour(css)?.alpha, `the bar page's ${css}`).toBe(0);
      await pressEnd(bar);
      await expectMeetingOver(app, main);
    } finally {
      await app.close();
      cleanup();
    }
  });

  test("Connect new project is a button on Home, and no page can switch the project's consent", async () => {
    test.setTimeout(120_000);
    const ws = workspace('howdunnit-e2e-header-');
    const fx = createFixtureProject(join(ws.base, 'fixture'));
    const app = await launchApp(ws.userData, {
      HOWDUNNIT_E2E: '1',
      HOWDUNNIT_E2E_PICK_FOLDER: fx.project,
      HOWDUNNIT_E2E_NOTES: 'scripted',
      CLAUDE_CONFIG_DIR: fx.claudeDir,
    });
    try {
      const main = await mainPage(app);
      await main.evaluate(() =>
        window.howdunnit.settingsSet({ setupDone: true, llm: { provider: 'fake', model: 'fake-model' } }),
      );
      await expect(main.getByTestId('connect-project')).toBeVisible(); // the empty home, with its own button
      await main.getByTestId('connect-project').click();
      await main.getByTestId('prepare-project').click(); // agreeing on the sheet: the project is prepared, so its card has a full menu
      await expect(main.getByTestId('card-status')).toHaveText('Ready', { timeout: 60_000 });

      await test.step('Home with a project still offers one Connect new project button, and one Start meeting', async () => {
        await expect(main.getByTestId('connect-project')).toHaveCount(1);
        await expect(main.getByTestId('connect-project')).toBeEnabled();
        await expect(main.getByTestId('start-meeting')).toHaveCount(1);
      });

      await test.step('the card menu offers Remove project', async () => {
        await main.getByTestId('card-menu').click();
        await expect(main.getByTestId('remove-project')).toBeVisible();
        await main.getByTestId('card-menu').click();
      });

      await test.step("no page can switch the project's consent: the bridge has no such method (threat-model rows T9 and T25)", async () => {
        expect(
          await main.evaluate(() => typeof (window.howdunnit as unknown as Record<string, unknown>).notesSetConsent),
        ).toBe('undefined');
        expect(await main.evaluate(() => Object.keys(window.howdunnit).filter((k) => /consent/i.test(k)))).toEqual([]);
      });
    } finally {
      await app.close();
      ws.cleanup();
    }
  });
});
