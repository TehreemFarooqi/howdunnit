// The whole first run on the built app: fresh user data, first-run setup, one provider (the fake one) with a dummy key,
// connect the synthetic fixture folder, agree on the prepare sheet, progress, the project card on Home, and a typed
// question answered from a project note. Two things the test cannot click are answered by environment variables that
// only count with HOWDUNNIT_E2E=1 in an unpackaged build: the folder picker (HOWDUNNIT_E2E_PICK_FOLDER) and the notes
// model (HOWDUNNIT_E2E_NOTES=scripted, which plays every stage of the build with fixed text through the real submit
// tools). The agreement itself is the sheet, clicked like a person would. No network is used.
import { expect, test, type Page } from '@playwright/test';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createFixtureProject } from '../helpers/fixture-project';
import { built, launchApp, mainPage, showAsk, showProject, storeDummyKey, removeTempDir } from './helpers';
import { tempDir } from '../helpers/temp';

test.describe('onboarding', () => {
  test.skip(!built && !process.env.CI, 'run `npm run build` first');
  test.beforeAll(() => {
    if (!built && process.env.CI) throw new Error('out/main/index.js is missing: run `npm run build` before test:e2e');
  });

  test('from a fresh start to an answer that cites a project note', async () => {
    test.setTimeout(120_000);
    const base = tempDir('howdunnit-onboarding-');
    const fx = createFixtureProject(join(base, 'fixture'));
    const userData = join(base, 'userData');
    mkdirSync(userData, { recursive: true });
    const app = await launchApp(userData, {
      HOWDUNNIT_E2E: '1',
      HOWDUNNIT_E2E_PICK_FOLDER: fx.project,
      HOWDUNNIT_E2E_NOTES: 'scripted',
      CLAUDE_CONFIG_DIR: fx.claudeDir,
    });
    try {
      const page = await mainPage(app);

      await test.step('1. setup needs a tested answers provider, then a tested transcription key, before anything else', async () => {
        expect((await page.evaluate(() => window.howdunnit.settingsGet())).setupDone).toBe(false);
        await expect(page.getByTestId('setup')).toBeVisible();
        // The GitHub build opens on the same film-strip page as the Store build, with the answers key's fields where the account buttons are.
        await expect(page.getByRole('heading', { name: 'You dunnit. Now for the how.' })).toBeVisible();
        await expect(page.getByRole('button', { name: /Create account|Sign in/ })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Use your own API keys' })).toHaveCount(0);
        await expect(page.getByTestId('go-home')).toHaveCount(0); // the logo is not a control here
        await page.getByTestId('llm-provider').selectOption('fake');
        // A provider with no default model starts with none (a model is never carried from the previous provider): choose one.
        await expect(page.getByTestId('llm-model')).toHaveValue('');
        // Said once, under Next, not also under the field.
        await expect(page.getByTestId('setup-next-hint')).toBeVisible();
        await expect(page.getByTestId('llm-model-needed')).toHaveCount(0);
        // A model whose prices are known, so the sheet shows a typical cost.
        await page.getByTestId('llm-model').fill('claude-sonnet-5-5');
        await page.getByTestId('llm-model').press('Enter');
        // The fake provider needs no key; a dummy one is stored where the OS key store allows, as the other specs do.
        await storeDummyKey(page);
        await page.getByTestId('llm-test').click();
        await expect(page.getByTestId('verify-result')).toHaveAttribute('data-ok', 'true');
        await expect(page.getByTestId('setup-later')).toHaveCount(0); // the answers step cannot be skipped
        await expect(page.getByTestId('setup-skip')).toHaveCount(0);
        await page.getByTestId('setup-next').click();
        await expect(page.getByTestId('stt-provider')).toBeVisible();
        // Finish waits for a good test of the transcription key (the fake speech service needs no key); Skip for now is there beside it.
        await expect(page.getByTestId('setup-skip')).toBeEnabled();
        await expect(page.getByTestId('setup-finish')).toBeDisabled();
        await expect(page.getByTestId('setup-finish-hint')).toBeVisible(); // says why Finish is disabled
        await page.getByTestId('stt-provider').selectOption('fake-stt');
        await page.getByTestId('stt-test').click();
        await expect(page.getByTestId('verify-result')).toHaveAttribute('data-ok', 'true');
        await expect(page.getByTestId('setup-finish')).toBeEnabled();
        await page.getByTestId('setup-finish').click();
        await expect(page.getByTestId('go-home')).toBeVisible();
        await expect.poll(async () => (await page.evaluate(() => window.howdunnit.settingsGet())).setupDone).toBe(true);
      });

      await test.step('2. connect the folder, read the sheet, agree on it', async () => {
        await showProject(page); // the empty home
        // Record what the progress rows show, since a small folder can be read and built between two polls: the text of the
        // card's progress and each row's state (`index:running|map:waiting|...`).
        await page.evaluate(() => {
          const seen: string[] = [];
          const states: string[] = [];
          (window as unknown as { __seen: string[]; __states: string[] }).__seen = seen;
          (window as unknown as { __seen: string[]; __states: string[] }).__states = states;
          const watch = (): void => {
            const el = document.querySelector('[data-testid="connect-progress"]');
            if (!el) return;
            const text = el.textContent?.trim();
            if (text && seen.at(-1) !== text) seen.push(text);
            const sig = [...el.querySelectorAll('li[data-testid^="progress-row-"]')]
              .map(
                (li) =>
                  `${li.getAttribute('data-testid')!.slice('progress-row-'.length)}:${/progress-rows__row--(\w+)/.exec(li.className)?.[1] ?? '?'}`,
              )
              .join('|');
            if (sig && states.at(-1) !== sig) states.push(sig);
          };
          new MutationObserver(watch).observe(document.body, {
            subtree: true,
            childList: true,
            characterData: true,
            attributes: true,
          });
        });
        await page.getByTestId('connect-project').click();
        await expect(page.getByTestId('prepare-sheet')).toBeVisible();
        // The short summary is shown first and the button is in view with no scrolling; the full list is behind a closed details element.
        await expect(page.getByTestId('disclosure-summary')).toContainText('Fake'); // names the provider the data goes to
        await expect(page.getByTestId('prepare-project')).toBeInViewport();
        await expect(page.getByTestId('disclosure-lines')).toBeHidden();
        await page.getByTestId('disclosure-details').locator('summary').click();
        await expect(page.getByTestId('disclosure-lines')).toContainText('Fake');
        await expect(page.getByTestId('prepare-project')).toBeInViewport();
        // Opening the sheet wrote no consent: the project exists, nothing is agreed and nothing is written yet.
        await expectNoConsent(page);
        await page.getByTestId('prepare-project').click();
        const progress = page.getByTestId('connect-progress');
        await expect(progress).toBeVisible({ timeout: 30_000 });
        await expect(page.getByTestId('card-status')).toHaveText('Ready', { timeout: 60_000 });
        const states = await page.evaluate(() => (window as unknown as { __states: string[] }).__states);
        const rowStates = (key: string): string[] =>
          states.map(
            (sig) =>
              sig
                .split('|')
                .find((x) => x.startsWith(`${key}:`))
                ?.split(':')[1] ?? '',
          );
        // Order only: a small folder can be read between two renders, so the read need not be seen running. No build row was seen running or done before the read was seen done.
        const firstDone = rowStates('index').indexOf('done');
        expect(firstDone).toBeGreaterThanOrEqual(0);
        // One row was shown for each stage.
        for (const key of ['index', 'map', 'decisions', 'pages', 'system'])
          expect(
            states.some((sig) => sig.split('|').some((x) => x.startsWith(`${key}:`))),
            `a row for ${key}`,
          ).toBe(true);
        for (const key of ['map', 'decisions', 'pages', 'system']) {
          expect(
            rowStates(key)
              .slice(0, firstDone)
              .every((st) => st === 'waiting' || st === ''),
          ).toBe(true);
        }
        // The build then ran: at least one build row was seen in progress or done.
        expect(
          ['map', 'decisions', 'pages', 'system'].some((k) =>
            rowStates(k).some((st) => st === 'running' || st === 'done'),
          ),
        ).toBe(true);
        await expect(page.getByTestId('project-facts')).toContainText('3 features from');
        await expect(page.getByTestId('prepare-sheet')).toHaveCount(0);
      });

      await test.step('3. the card says what was written and when', async () => {
        await showProject(page);
        await expect(page.getByTestId('project-card')).toContainText('howdunnit billing sample');
        await expect(page.getByTestId('project-facts')).toContainText(
          /\d+ features? from \d+ files\. Project notes written \d+ \w{3}/,
        );
        await expect(page.getByTestId('start-meeting')).toBeVisible();
      });

      await test.step('4. a typed question is answered from a project note', async () => {
        await showAsk(page);
        await page.getByTestId('ask-input').fill('Give me an overview of the project');
        await page.getByTestId('ask-submit').click();
        await expect(page.getByTestId('answer-text')).toContainText('Fake answer from', { timeout: 30_000 });
        await expect(page.getByTestId('source-file').first()).toContainText('src/', { timeout: 30_000 });
        await expect(page.getByTestId('not-found')).toHaveCount(0);
      });

      await test.step('5. catch up on changes: one file changed, the pages are rewritten; a second click finds nothing', async () => {
        await showProject(page);
        appendFileSync(join(fx.project, 'src', 'queue.ts'), '\n// one more line\n');
        await page.getByTestId('catch-up').click();
        const line = page.getByTestId('catch-up-result');
        await expect(line).toContainText(/\b1 changed file/, { timeout: 60_000 }); // the count of changed files is the variable part
        await expect(page.getByTestId('card-status')).toHaveText('Ready', { timeout: 60_000 });
        await page.getByTestId('catch-up').click();
        // Nothing changed since: the line is there, and it no longer reports a changed file.
        await expect(page.getByTestId('catch-up-result')).toBeVisible({ timeout: 60_000 });
        await expect(page.getByTestId('catch-up-result')).not.toContainText(/\b1 changed file/, { timeout: 60_000 });
      });
    } finally {
      await app.close();
      removeTempDir(base);
    }
  });

  /** A fresh app on the fake provider, already past setup, with the fixture folder answering the picker. */
  async function freshApp(
    prefix: string,
  ): Promise<{ app: Awaited<ReturnType<typeof launchApp>>; page: Page; base: string }> {
    const base = tempDir(prefix);
    const fx = createFixtureProject(join(base, 'fixture'));
    const userData = join(base, 'userData');
    mkdirSync(userData, { recursive: true });
    const app = await launchApp(userData, {
      HOWDUNNIT_E2E: '1',
      HOWDUNNIT_E2E_PICK_FOLDER: fx.project,
      HOWDUNNIT_E2E_NOTES: 'scripted',
      CLAUDE_CONFIG_DIR: fx.claudeDir,
    });
    const page = await mainPage(app);
    await page.evaluate(() =>
      window.howdunnit.settingsSet({ setupDone: true, llm: { provider: 'fake', model: 'fake-model' } }),
    );
    await expect(page.getByTestId('connect-project')).toBeVisible();
    return { app, page, base };
  }

  /** One project exists, with no consent record and no notes. */
  async function expectNoConsent(page: Page): Promise<void> {
    const projects = await page.evaluate(() => window.howdunnit.projectList());
    expect(projects).toHaveLength(1);
    const st = await page.evaluate((id) => window.howdunnit.notesStatus(id), projects[0]!.id);
    expect(st.consent).toBeNull();
    expect(st.notes).toHaveLength(0);
  }

  test('Stop while the project notes are written ends the card as stopped, and Continue finishes the build to Ready', async () => {
    test.setTimeout(120_000);
    const { app, page, base } = await freshApp('howdunnit-stop-');
    try {
      await page.getByTestId('connect-project').click();
      await expect(page.getByTestId('prepare-sheet')).toBeVisible();
      await page.getByTestId('prepare-project').click();
      // The stand-in waits 1.5 s before each stage's submission, so Stop is on screen for several seconds once the build starts.
      const stop = page.getByTestId('stop-build');
      await expect(stop).toBeVisible({ timeout: 30_000 });
      await stop.click();
      await expect(page.getByTestId('card-status')).toHaveText('Stopped', { timeout: 30_000 });
      await expect(page.getByTestId('continue-preparing')).toBeVisible();
      await expect(page.getByTestId('stop-build')).toHaveCount(0);
      await page.getByTestId('continue-preparing').click();
      await expect(page.getByTestId('card-status')).toHaveText('Ready', { timeout: 60_000 });
      await expect(page.getByTestId('project-facts')).toContainText('3 features from');
    } finally {
      await app.close();
      removeTempDir(base);
    }
  });

  test('cancelling the sheet leaves a "Not read yet" card with no consent; the card leads back to the sheet and Escape closes it', async () => {
    test.setTimeout(60_000);
    const { app, page, base } = await freshApp('howdunnit-cancel-');
    try {
      await page.getByTestId('connect-project').click();
      await expect(page.getByTestId('prepare-sheet')).toBeVisible();
      await page.getByTestId('prepare-cancel').click();
      await expect(page.getByTestId('prepare-sheet')).toHaveCount(0);
      await expect(page.getByTestId('card-status')).toHaveText('Not read yet');
      expect((await page.evaluate(() => window.howdunnit.settingsGet())).projects).toHaveLength(1);
      await expectNoConsent(page);
      await page.getByTestId('read-project').click();
      await expect(page.getByTestId('prepare-sheet')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('prepare-sheet')).toHaveCount(0);
      await expect(page.getByTestId('read-project')).toBeFocused();
      await expectNoConsent(page);
    } finally {
      await app.close();
      removeTempDir(base);
    }
  });
  test('setup can be finished with Skip for now, with no transcription key, and Start meeting then opens Settings', async () => {
    test.setTimeout(120_000);
    const base = tempDir('howdunnit-onboarding-skip-');
    const fx = createFixtureProject(join(base, 'fixture'));
    const userData = join(base, 'userData');
    mkdirSync(userData, { recursive: true });
    const app = await launchApp(userData, { HOWDUNNIT_E2E: '1', CLAUDE_CONFIG_DIR: fx.claudeDir });
    try {
      const page = await mainPage(app);
      await expect(page.getByTestId('setup')).toBeVisible();
      await page.getByTestId('llm-provider').selectOption('fake');
      await page.getByTestId('llm-model').fill('claude-sonnet-5-5');
      await page.getByTestId('llm-model').press('Enter');
      await storeDummyKey(page);
      await page.getByTestId('llm-test').click();
      await expect(page.getByTestId('verify-result')).toHaveAttribute('data-ok', 'true');
      await page.getByTestId('setup-next').click();
      // Nothing was tested on this step: Finish is disabled and Skip for now is not.
      await expect(page.getByTestId('setup-finish')).toBeDisabled();
      await expect(page.getByTestId('setup-skip')).toBeEnabled();
      await page.getByTestId('setup-skip').click();
      await expect(page.getByTestId('go-home')).toBeVisible();
      await expect.poll(async () => (await page.evaluate(() => window.howdunnit.settingsGet())).setupDone).toBe(true);
      expect((await page.evaluate(() => window.howdunnit.secretsStatus())).deepgram).not.toBe(true);
    } finally {
      await app.close();
      removeTempDir(base);
    }
  });
});
