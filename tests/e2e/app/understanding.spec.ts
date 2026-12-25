// One project through everything that happens to what the app understands of it: prepared, asked, its files changed,
// removed and added, a catch-up stopped and taken up again, another provider chosen, and the project removed. The models
// are the stand-ins of this folder, which keep what they were sent. No network is used.
import { expect, test } from '@playwright/test';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFixtureProject } from '../../helpers/fixture-project';
import { tempDir } from '../../helpers/temp';
import { built, launchApp, mainPage, removeTempDir, showAsk, showProject } from '../helpers';
import type { Received } from './received';

/** Every file under a folder, whatever its depth. */
const filesUnder = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => join(e.parentPath, e.name))
    : [];

/** The files that hold the words. A file the app still has open and cannot be read holds nothing a test can see. */
const holding = (dir: string, words: string): string[] =>
  filesUnder(dir).filter((file) => {
    try {
      return readFileSync(file).includes(words);
    } catch {
      return false;
    }
  });

test.describe('what the app understands of a project', () => {
  test.skip(!built && !process.env.CI, 'run `npm run build` first');

  test('follows the code, stops, changes provider and leaves nothing behind', async () => {
    test.setTimeout(240_000);
    const base = tempDir('howdunnit-understanding-');
    const fx = createFixtureProject(join(base, 'fixture'));
    const userData = join(base, 'userData');
    mkdirSync(userData, { recursive: true });
    const app = await launchApp(userData, {
      HOWDUNNIT_E2E: '1',
      HOWDUNNIT_E2E_PICK_FOLDER: fx.project,
      HOWDUNNIT_E2E_NOTES: 'scripted',
      HOWDUNNIT_E2E_SECOND_PROVIDER: '1',
      CLAUDE_CONFIG_DIR: fx.claudeDir,
    });
    try {
      const page = await mainPage(app);
      const sent = (): Promise<Received[]> =>
        app.evaluate(() => (globalThis as unknown as { __howdunnitReceived: Received[] }).__howdunnitReceived);
      const since = async (from: number, by: Received['by']) => (await sent()).slice(from).filter((r) => r.by === by);
      const card = page.getByTestId('card-status');
      const idle = async () => {
        await expect(card).toHaveText('Ready', { timeout: 60_000 });
        await expect(page.getByTestId('stop-build')).toHaveCount(0, { timeout: 60_000 });
      };
      /** One press of the button, waited for; returns what the writer was sent for it. */
      const catchUp = async (): Promise<Received[]> => {
        await showProject(page);
        const from = (await sent()).length;
        await page.getByTestId('catch-up').click();
        await expect(page.getByTestId('catch-up-result')).toBeVisible({ timeout: 60_000 });
        await idle();
        return since(from, 'writer');
      };
      /** Asks a typed question and returns what the answering stand-in was sent for it. */
      const ask = async (question: string): Promise<Received> => {
        await showAsk(page);
        const from = (await sent()).length;
        await page.getByTestId('ask-input').fill(question);
        await page.getByTestId('ask-submit').click();
        await expect.poll(async () => (await since(from, 'answer')).length).toBe(1);
        await expect(page.getByTestId('answer-text').last()).toContainText('That is where we handle it.');
        return (await since(from, 'answer'))[0];
      };

      await test.step('1. prepare', async () => {
        await page.evaluate(() =>
          window.howdunnit.settingsSet({ setupDone: true, llm: { provider: 'fake', model: 'fake-model' } }),
        );
        await showProject(page);
        await page.getByTestId('connect-project').click();
        await page.getByTestId('prepare-project').click();
        await idle();
        await expect(page.getByTestId('project-facts')).toContainText('4 features from');
      });

      await test.step('2. an answer that cites code shows its file', async () => {
        await ask('Show me the code that claims queued jobs');
        await expect(page.getByTestId('source-file').last()).toContainText('src/queue.ts');
      });

      await test.step('2b. an answer that cites one part of the overview shows the file of that part', async () => {
        await ask('What does the overview say about Release notes?');
        const files = page.getByTestId('answer-sources').last().getByTestId('source-file');
        await expect(files).toHaveText([/src\/notes\.ts/]);
      });

      await test.step('3. a changed file: the new words of its paragraph go with the next question', async () => {
        // A file that only its own part rests on, so that single paragraphs are written again.
        appendFileSync(join(fx.project, 'src', 'notes.ts'), '\n// e2e: now Releases are stamped twice.\n');
        expect((await catchUp()).length).toBeGreaterThan(0);
        // The words stand in the paragraph of the guide, not only in the line of code sent beside it.
        const next = await ask('Which release marker is kept?');
        expect(next.text).toContain('`src/notes.ts`. Releases are stamped twice.');
        expect(await catchUp()).toEqual([]);
      });

      await test.step('4. a deleted file: its part leaves the answers and the count', async () => {
        rmSync(join(fx.project, 'src', 'billing.ts'));
        await catchUp();
        await expect(page.getByTestId('project-facts')).toContainText('3 features from');
        const next = await ask('Give me an overview of the project');
        expect(next.text).not.toContain('### Billing');
        expect(next.text).not.toContain('An invoice is totalled.');
        expect(await catchUp()).toEqual([]);
      });

      await test.step('5. a new file: its part is there', async () => {
        writeFileSync(
          join(fx.project, 'src', 'refunds.ts'),
          '// e2e: part Refunds in src/refunds.ts\nexport function refund(cents: number) {\n  return -cents;\n}\n',
        );
        await catchUp();
        await expect(page.getByTestId('project-facts')).toContainText('4 features from');
        expect((await ask('How are refunds counted?')).text).toContain('Refunds are counted in');
        expect(await catchUp()).toEqual([]);
      });

      await test.step('6. a catch-up stopped while the writer is asked is taken up by the next press', async () => {
        // A file that only its own part rests on, so that single paragraphs are written again.
        appendFileSync(join(fx.project, 'src', 'refunds.ts'), '// e2e: now A stopped refund is taken up again.\n');
        await showProject(page);
        const from = (await sent()).length;
        await page.getByTestId('catch-up').click();
        // Stopped while the call that writes the changed paragraphs has no reply yet.
        const rewrite = 'The code of some files of this project changed.';
        const asked = async () => (await since(from, 'writer')).some((r) => r.text.includes(rewrite));
        await expect.poll(asked, { timeout: 60_000, intervals: [100] }).toBe(true);
        await page.getByTestId('stop-build').click();
        await expect(page.getByTestId('stop-build')).toHaveCount(0, { timeout: 60_000 });
        const anew = 'paid back. A stopped refund is taken up again.';
        const stale = (await ask('How are refunds counted?')).text;
        expect(stale).not.toContain(anew);
        expect(stale).toContain('written before its code last changed');
        // A stopped card offers to go on: that is the next press.
        await showProject(page);
        await expect(card).toHaveText('Stopped');
        const resumedFrom = (await sent()).length;
        await page.getByTestId('continue-preparing').click();
        await idle();
        const next = await since(resumedFrom, 'writer');
        expect(next.map((r) => r.text.includes(rewrite))).toContain(true);
        // The paragraphs asked for by the press have their new words in the next question.
        expect((await ask('How are refunds counted?')).text).toContain(anew);
        expect(await catchUp()).toEqual([]);
      });

      await test.step('7. another provider chosen in Settings answers the next question', async () => {
        await page.getByTestId('open-settings').click();
        await page.getByTestId('llm-provider').selectOption('fake-two');
        await page.getByTestId('llm-model').fill('fake-model');
        await page.getByTestId('llm-model').press('Enter');
        await expect
          .poll(async () => (await page.evaluate(() => window.howdunnit.settingsGet())).llm.provider)
          .toBe('fake-two');
        await showProject(page);
        await idle();
        const next = await ask('How are refunds counted?');
        expect(next.provider).toBe('fake-two');
        expect(next.text).toContain('paid back. A stopped refund is taken up again.');
      });

      await test.step('8. the project removed: nothing of it is on the disk and nothing is sent', async () => {
        expect(holding(userData, 'A stopped refund is taken up again.').length).toBeGreaterThan(0);
        await showProject(page);
        await page.getByTestId('card-menu').click();
        await page.getByTestId('remove-project').click();
        await page.getByTestId('remove-project-yes').click();
        await expect(page.getByTestId('project-card')).toHaveCount(0, { timeout: 30_000 });
        expect(filesUnder(join(userData, 'projects'))).toEqual([]);
        expect(holding(userData, 'A stopped refund is taken up again.')).toEqual([]);
        const after = (await sent()).length;
        // The same folder connected again is a project nobody agreed to send: it is not prepared and nothing leaves.
        await page.getByTestId('connect-project').click();
        await expect(page.getByTestId('prepare-sheet')).toBeVisible();
        appendFileSync(join(fx.project, 'src', 'queue.ts'), '\n// changed once more\n');
        await page.waitForTimeout(3000);
        expect((await sent()).length).toBe(after);
      });
    } finally {
      await app.close();
      removeTempDir(base);
    }
  });
});
