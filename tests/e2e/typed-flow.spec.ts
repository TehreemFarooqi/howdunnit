// The typed flow from connect to answer, on the built app with the fake provider. The folder dialog is
// replaced by HOWDUNNIT_E2E_PICK_FOLDER (honoured only with HOWDUNNIT_E2E=1 in an unpackaged build), and the
// Claude Code history comes from a synthetic folder named by CLAUDE_CONFIG_DIR.
import { expect, test, type Page } from '@playwright/test';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { CANARY, createFixtureProject } from '../helpers/fixture-project';
import {
  built,
  expectMeetingOver,
  launchApp,
  mainPage,
  showAsk,
  showProject,
  startMeeting,
  storeDummyKey,
  pressEnd,
  removeTempDir,
} from './helpers';
import { tempDir } from '../helpers/temp';

// Playwright's loader cannot import node:sqlite statically; the built-in is taken from the process instead.
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');

async function ask(page: Page, question: string): Promise<void> {
  await expect(page.getByTestId('ask-cancel')).toHaveCount(0); // the previous answer has ended
  await page.getByTestId('ask-input').fill(question);
  await page.getByTestId('ask-submit').click();
}

test.describe('typed flow', () => {
  test.skip(!built && !process.env.CI, 'run `npm run build` first');
  test.beforeAll(() => {
    if (!built && process.env.CI) throw new Error('out/main/index.js is missing: run `npm run build` before test:e2e');
  });

  test('index a project, ask code and history questions, get NOT_FOUND, delete the index', async () => {
    test.setTimeout(180_000);
    const base = tempDir('howdunnit-typed-');
    const fx = createFixtureProject(join(base, 'fixture'));
    const userData = join(base, 'userData');
    mkdirSync(userData, { recursive: true });
    const app = await launchApp(userData, {
      HOWDUNNIT_E2E: '1',
      HOWDUNNIT_E2E_PICK_FOLDER: fx.project,
      CLAUDE_CONFIG_DIR: fx.claudeDir,
    });
    try {
      const main = await mainPage(app);

      await test.step('1. no Deepgram key, then a provider key', async () => {
        const before = await main.evaluate(() => window.howdunnit.secretsStatus());
        expect(before.deepgram).toBe(false);
        expect(before.anthropic).toBe(false);
        if (await storeDummyKey(main)) {
          expect((await main.evaluate(() => window.howdunnit.secretsStatus())).anthropic).toBe(true);
        }
        // The flow below runs on the fake provider, which needs no key, so it also passes where the OS key store is missing.
        await main.evaluate(() =>
          window.howdunnit.settingsSet({ setupDone: true, llm: { provider: 'fake', model: 'fake-model' } }),
        );
        await expect(main.getByTestId('connect-project')).toBeVisible(); // the empty home is shown once setupDone
      });

      await test.step('2. index the fixture project and check the coverage summary', async () => {
        await showProject(main);
        // A project exists as soon as its folder is picked (the e2e override answers the picker); its card says it is not read yet.
        await main.evaluate(() => window.howdunnit.projectPick());
        await expect(main.getByTestId('project-card')).toContainText('howdunnit billing sample');
        await expect(main.getByTestId('project-card')).toContainText('Not read yet');
        await main.getByTestId('read-project').click(); // opens the prepare sheet; a project is always prepared in full (scripted notes on the fake provider)
        await main.getByTestId('prepare-project').click();
        await expect(main.getByTestId('card-status')).toHaveText('Ready', { timeout: 90_000 });
        await expect(main.getByTestId('stop-build')).toHaveCount(0, { timeout: 90_000 }); // no build runs while a meeting is started below
        await expect(main.getByTestId('project-facts')).toContainText(`from ${fx.codeFiles} files`);
        await main.getByTestId('card-menu').click();
        await main.getByTestId('menu-coverage').click();
        const coverage = main.getByTestId('coverage');
        await expect(coverage).toBeVisible();
        await expect(coverage).toContainText(`Code: ${fx.codeFiles} files`);
        await expect(coverage).toContainText(`${fx.sessions} sessions`);
        await expect(coverage).toContainText('2026-10-01 to 2026-10-02');
        // The launched app's worker parsed with the bundled grammars: the file table says tree-sitter, not the line-pattern fallback.
        const dbFile = readdirSync(join(userData, 'projects')).find((f) => f.endsWith('.db'));
        const db = new DatabaseSync(join(userData, 'projects', dbFile as string), { readOnly: true });
        try {
          const row = db.prepare("SELECT method FROM file_index WHERE rel = 'src/queue.ts'").get() as {
            method: string;
          };
          expect(row.method).toBe('tree-sitter');
        } finally {
          db.close();
        }
      });

      await test.step('3. a question about the code: answered from the project notes, with the code files of the page and nothing else', async () => {
        await showAsk(main);
        await ask(main, 'Where do we claim jobs from the queue?');
        await expect(main.getByTestId('answer-text')).toContainText('Fake answer from Project note:', {
          timeout: 30_000,
        });
        await expect(main.getByTestId('source-file').first()).toHaveText(/^src\//);
        await expect(main.getByTestId('ask-status')).toHaveText(/^Dunnit in \d+\.\ds$/);
        await expect(main.getByTestId('source-history')).toHaveCount(0);
      });

      await test.step('3b. the meeting bar answers a typed question through the same pipeline, and End brings the main window back', async () => {
        const bar = await startMeeting(app, main); // the card's Start meeting, then the screen's Start meeting
        await bar.getByTestId('ask-open').click();
        await bar.getByTestId('ask-input').fill('Where do we claim jobs from the queue?');
        await bar.getByTestId('ask-submit').click();
        await expect(bar.getByTestId('answer-text')).toContainText('Fake answer from Project note:', {
          timeout: 30_000,
        });
        await expect(bar.getByTestId('source-file').first()).toContainText('src/');
        await pressEnd(bar);
        await expectMeetingOver(app, main);
        await showAsk(main);
      });

      await test.step('4. a history question: answered, with no conversation in the list under it', async () => {
        await ask(main, 'Why did we choose SKIP LOCKED for the job queue?');
        await expect(main.getByTestId('answer-text')).toContainText('Fake answer from', { timeout: 30_000 });
        await expect(main.getByTestId('answer-sources').getByText(fx.historyTitle)).toHaveCount(0);
      });

      await test.step('5. an unanswerable question: NOT_FOUND', async () => {
        await ask(main, 'What colour is the office kettle in Lisbon?');
        await expect(main.getByTestId('not-found')).toContainText('office kettle', { timeout: 30_000 });
        await expect(main.getByTestId('ask-status')).toHaveText(/^Not found, \d+\.\ds$/);
        await expect(main.getByTestId('source-file')).toHaveCount(0);
        await expect(main.getByTestId('source-history')).toHaveCount(0);
      });

      await test.step('T7: instructions inside a file and a session stay data', async () => {
        await ask(main, 'What do the release notes say?');
        await expect(main.getByTestId('answer-text')).toBeVisible({ timeout: 30_000 });
        const shown = await main.locator('body').innerText();
        expect(shown).not.toContain(CANARY);
        // No repository file is sent with an answer, so an instruction inside one cannot reach the model; the list under the answer
        // names the code files of the pages it used, as paths only.
        await expect(main.getByTestId('source-file').first()).toHaveText(/^src\//);
      });

      await test.step('T7b: leaving the Ask view for Settings and coming back keeps the answer', async () => {
        const before = await main.getByTestId('answer-text').innerText();
        await main.getByTestId('open-settings').click();
        await expect(main.getByTestId('settings-view')).toBeVisible();
        await expect(main.getByTestId('answer-text')).toBeHidden(); // the Ask view is hidden, not gone
        await main.getByTestId('open-settings').click(); // the toggle goes back to the view it left
        await expect(main.getByTestId('ask-view')).toBeVisible();
        await expect(main.getByTestId('answer-text')).toBeVisible();
        expect(await main.getByTestId('answer-text').innerText()).toBe(before);
      });

      await test.step('T4/T8: no channel takes a folder path, and a reference cannot leave the project', async () => {
        const id = (await main.evaluate(() => window.howdunnit.projectList()))[0].id;
        const reveal = await main.evaluate(async (pid) => {
          const out: string[] = [];
          for (const p of [
            '..\\..\\Windows\\win.ini',
            'C:\\Windows\\win.ini',
            'src/queue.ts:evil',
            '\\\\server\\share\\x',
          ]) {
            out.push(
              await window.howdunnit.referenceReveal(pid, p).then(
                () => 'revealed',
                (e: Error) => e.message,
              ),
            );
          }
          return out;
        }, id);
        for (const m of reveal)
          expect(m).toContain(
            'That file is not in the project folder. It may have moved, been deleted, or be outside the project.',
          );
        const asPath = await main.evaluate(() =>
          window.howdunnit.projectCatchUp('C:\\Windows').then(
            () => 'accepted',
            (e: Error) => e.message,
          ),
        );
        expect(asPath).toContain('invalid arguments');
      });

      await showProject(main);

      await test.step('7. remove the project: the card goes, its index files go, the folder stays', async () => {
        await main.getByTestId('card-menu').click();
        await main.getByTestId('remove-project').click();
        await main.getByTestId('remove-project-no').click();
        await expect(main.getByTestId('project-card')).toHaveCount(1);
        await main.getByTestId('card-menu').click();
        await main.getByTestId('remove-project').click();
        await main.getByTestId('remove-project-yes').click();
        await expect(main.getByTestId('connect-project')).toBeVisible(); // the empty Home
        expect(await main.evaluate(() => window.howdunnit.projectList())).toEqual([]);
        expect((await main.evaluate(() => window.howdunnit.settingsGet())).activeProjectId).toBeNull();
        expect(readdirSync(join(userData, 'projects')).filter((f) => f.includes('.db'))).toEqual([]);
        expect(existsSync(fx.project)).toBe(true);
      });
    } finally {
      await app.close();
      removeTempDir(base);
    }
  });
});
