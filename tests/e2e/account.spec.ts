// The Howdunnit account, on the built app. The Store flavour is a build of its own (out-store/, made by global-setup.ts) pointed at a fake
// account server on 127.0.0.1: sign in through the pasted-code path, switch answers to the account through the confirmation, and get one
// typed answer. The GitHub flavour (out/) shows no account and answers on a keyed provider with the server stopped.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createFixtureProject } from '../helpers/fixture-project';
import { tempDir } from '../helpers/temp';
import { startFakeAccountServer, type FakeAccountServer } from './app/fake-account-server';
import {
  built,
  expectMeetingOver,
  indexFixture,
  launchApp,
  mainPage,
  openStartScreen,
  pressEnd,
  reopenHome,
  removeTempDir,
  showAsk,
  startMeeting,
  storeMain,
  storeDummyKey,
} from './helpers';
import { ACCOUNT_SENTENCES, LISTEN_SENTENCES } from '../../src/shared/account-reasons';
import { PAYMENT_SENTENCES } from '../../src/shared/payments';

test.describe('Howdunnit account', () => {
  test.skip(!built && !process.env.CI, 'run `npm run build` first');
  test.beforeAll(() => {
    if (!built && process.env.CI) throw new Error('out/main/index.js is missing: run `npm run build` before test:e2e');
  });

  /** The page a sign-in opened in the system browser, as the test build recorded it instead of opening it. */
  async function openedSignIn(app: ElectronApplication): Promise<URL> {
    await expect
      .poll(() =>
        app.evaluate(() => (globalThis as { __howdunnitOpenedUrls?: string[] }).__howdunnitOpenedUrls?.length),
      )
      .toBe(1);
    const [opened] = await app.evaluate(
      () => (globalThis as { __howdunnitOpenedUrls?: string[] }).__howdunnitOpenedUrls!,
    );
    return new URL(opened!);
  }

  /** Every page the app has opened in the system browser, in order, once there are `count` of them. */
  async function openedPages(app: ElectronApplication, count: number): Promise<URL[]> {
    await expect
      .poll(() =>
        app.evaluate(() => (globalThis as { __howdunnitOpenedUrls?: string[] }).__howdunnitOpenedUrls?.length),
      )
      .toBe(count);
    const all = await app.evaluate(() => (globalThis as { __howdunnitOpenedUrls?: string[] }).__howdunnitOpenedUrls!);
    return all.map((u) => new URL(u));
  }

  const inDialog = (page: Page): Promise<boolean> =>
    page.evaluate(() => !!document.activeElement?.closest('[data-testid="hosted-confirm"]'));
  const focusedName = (page: Page): Promise<string> =>
    page.evaluate(() => (document.activeElement as HTMLElement | null)?.textContent?.trim() ?? '');

  test('Store flavour: sign in with a pasted code, switch answers to the account, get one answer', async () => {
    test.setTimeout(180_000);
    const server: FakeAccountServer = await startFakeAccountServer();
    const base = tempDir('howdunnit-account-');
    let app: ElectronApplication | undefined;
    let challenge = '';
    try {
      const fx = createFixtureProject(join(base, 'fixture'));
      const userData = join(base, 'userData');
      mkdirSync(userData, { recursive: true });
      // The Store build runs as `electron out-store/main/index.js`, so app.getAppPath() is not the repository root: resources/models and
      // the icon are not found there, and this journey runs without the semantic model.
      app = await launchApp(
        userData,
        {
          HOWDUNNIT_E2E: '1',
          HOWDUNNIT_E2E_OPEN_EXTERNAL: 'capture',
          HOWDUNNIT_E2E_PICK_FOLDER: fx.project,
          HOWDUNNIT_SERVER_URL: server.url,
          CLAUDE_CONFIG_DIR: fx.claudeDir,
        },
        storeMain,
      );
      const running: ElectronApplication = app;
      const main = await mainPage(running);
      await indexFixture(main); // the fake provider reads the project: the account takes over once it is signed in

      await test.step('Settings lists the account; Sign in opens the sign-in page with a challenge', async () => {
        await main.getByTestId('open-settings').click();
        await expect(main.getByTestId('settings-view')).toBeVisible();
        await main.getByTestId('llm-provider').selectOption({ label: 'Howdunnit account' });
        await expect(main.getByRole('button', { name: 'Sign in' })).toBeVisible();
        await expect(main.getByLabel('Paste code')).toHaveCount(0); // the field is for a sign-in that waits
        await main.getByRole('button', { name: 'Sign in' }).click();
        await expect(main.getByRole('button', { name: 'Open the sign-in page again' })).toBeFocused();
        const url = await openedSignIn(running);
        expect(`${url.origin}${url.pathname}`).toBe(`${server.url}/app/sign-in`);
        expect([...url.searchParams.keys()].sort()).toEqual(['challenge', 'state']);
        challenge = url.searchParams.get('challenge')!;
      });

      await test.step('a code minted for that challenge, pasted, signs in', async () => {
        await main.getByLabel('Paste code').fill(server.mintCode(challenge));
        await main.getByRole('button', { name: 'Use code' }).click();
        await expect(main.getByText(server.email)).toBeVisible({ timeout: 30_000 });
        await expect(main.getByRole('button', { name: 'Sign out' })).toBeFocused();
        await expect
          .poll(() => main.evaluate(() => window.howdunnit.accountStatus()))
          .toMatchObject({ signedIn: true, status: 'active', email: server.email });
        const [redeem] = server.to('/app/token');
        const sent = JSON.parse(redeem!.body) as Record<string, string>;
        expect(Object.keys(sent).sort()).toEqual(['code', 'verifier']); // exactly these two, nothing else leaves
        expect(createHash('sha256').update(sent.verifier!).digest('base64url')).toBe(challenge);
      });

      await test.step('the confirmation: focus goes in and stays in, Escape closes it and gives focus back to its opener', async () => {
        const use = main.getByRole('button', { name: 'Use Howdunnit account for answers' });
        await use.click();
        const dialog = main.getByRole('dialog', { name: 'Use Howdunnit account' });
        await expect(dialog).toBeVisible();
        await expect(dialog.getByText('howdunnit billing sample')).toBeVisible(); // the prepared project it names
        expect(await inDialog(main)).toBe(true);
        for (let i = 0; i < 6; i++) {
          await main.keyboard.press('Tab');
          expect(await inDialog(main), `after Tab ${i + 1}`).toBe(true);
        }
        await main.keyboard.press('Shift+Tab');
        expect(await inDialog(main)).toBe(true);
        await main.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        await expect(use).toBeFocused();
        expect((await main.evaluate(() => window.howdunnit.settingsGet())).llm.provider).toBe('fake'); // cancelling changed nothing
      });

      await test.step('confirming switches answers to the account and puts focus on Sign out', async () => {
        await main.getByRole('button', { name: 'Use Howdunnit account for answers' }).click();
        const dialog = main.getByRole('dialog', { name: 'Use Howdunnit account' });
        await dialog.getByRole('button', { name: 'Use Howdunnit account' }).click();
        await expect(dialog).toHaveCount(0);
        await expect(main.getByRole('button', { name: 'Use Howdunnit account for answers' })).toHaveCount(0);
        await expect.poll(() => focusedName(main)).toBe('Sign out');
        expect((await main.evaluate(() => window.howdunnit.settingsGet())).llm.provider).toBe('howdunnit');
      });

      await test.step('Settings draws the plan meters for an active account, by role and name', async () => {
        const meters = main.getByRole('meter');
        await expect(meters).toHaveCount(5);
        for (const name of ['Meeting time', 'Typed questions', 'New pages', 'Page updates', 'Projects'])
          await expect(main.getByRole('meter', { name })).toBeVisible();
        await expect(main.getByRole('meter', { name: 'Projects' })).toHaveAttribute('aria-valuemax', '2');
        server.setUsage({ typedQuestions: 500 });
        await main.reload(); // the panel reads the status from the server on load
        await main.getByTestId('open-settings').click();
        await expect(main.getByTestId('settings-view')).toBeVisible();
        await expect(main.getByRole('meter', { name: 'Typed questions' })).toHaveAttribute('aria-valuenow', '500');
        await expect(main.getByTestId('plan-meters').getByRole('alert')).toHaveCount(0); // a full meter is not an alarm
        server.setUsage({ typedQuestions: 0 });
      });

      await test.step('one typed question is answered through the server, with a source', async () => {
        await main.getByTestId('go-home').click();
        await showAsk(main);
        await main.getByTestId('ask-input').fill('Where do we claim jobs from the queue?');
        await main.getByTestId('ask-submit').click();
        await expect(main.getByTestId('answer-text')).toContainText('Answer through the account server.', {
          timeout: 30_000,
        });
        await expect(main.getByTestId('source-file').first()).toHaveText(/^src\//);
      });

      await test.step('the answer shows the AI notice and two thumbs; a click marks it pressed, shows the tick, and the server gets that one rating', async () => {
        await expect(main.getByText('Answers are written by AI and can be wrong.')).toBeVisible();
        const good = main.getByRole('button', { name: 'Good answer' });
        const bad = main.getByRole('button', { name: 'Bad answer' });
        await expect(good).toHaveAttribute('aria-pressed', 'false');
        expect(server.to('/app/feedback')).toHaveLength(0);
        await bad.click();
        await expect(bad).toHaveAttribute('aria-pressed', 'true');
        await expect(main.getByRole('status').filter({ hasText: 'Thanks, sent' })).toHaveCount(1);
        await expect(bad).toBeFocused(); // the clicked thumb keeps keyboard focus while and after it sends
        await expect(good).toBeEnabled();
        await expect(good).toHaveAttribute('aria-pressed', 'false');
        const sent = server.to('/app/feedback');
        expect(sent).toHaveLength(1);
        expect(sent[0]!.apiKey).toBe(server.token);
        const body = JSON.parse(sent[0]!.body) as Record<string, unknown>;
        expect(Object.keys(body).sort()).toEqual(
          ['answer', 'answerId', 'answeredAt', 'model', 'notFound', 'question', 'rating'].sort(),
        );
        expect(body).toMatchObject({
          rating: 'down',
          question: 'Where do we claim jobs from the queue?',
          notFound: false,
        });
        expect(body.answer).toContain('Answer through the account server.');
        //SHOT-MAIN
        // The other thumb changes the rating: the same answer, a second request.
        await good.click();
        await expect(good).toHaveAttribute('aria-pressed', 'true');
        await expect(bad).toHaveAttribute('aria-pressed', 'false');
        const again = server.to('/app/feedback');
        expect(again).toHaveLength(2);
        expect((JSON.parse(again[1]!.body) as { answerId: string; rating: string }).rating).toBe('up');
        expect((JSON.parse(again[1]!.body) as { answerId: string }).answerId).toBe(body.answerId);
      });

      await test.step('a typed question the account refuses for its plan shows that sentence', async () => {
        server.setMessagesRefusal('typed_questions_used');
        await main.getByTestId('go-home').click();
        await showAsk(main);
        await main.getByTestId('ask-input').fill('Where do we claim jobs from the queue?');
        await main.getByTestId('ask-submit').click();
        await expect(main.getByTestId('ask-error')).toContainText(ACCOUNT_SENTENCES.typed_questions_used, {
          timeout: 30_000,
        });
        server.setMessagesRefusal(null);
      });

      await test.step('a meeting listens through the account: a pass for the PC audio, and the speech service opened with that pass', async () => {
        await main.getByTestId('go-home').click();
        const bar = await startMeeting(running, main);
        const asked = server.to('/listen/token');
        expect(asked).toHaveLength(1); // the microphone is off by default: one stream
        expect(asked[0]!.apiKey).toBe(server.token);
        const sent = JSON.parse(asked[0]!.body) as Record<string, string>;
        expect(Object.keys(sent).sort()).toEqual(['meetingId', 'stream']);
        expect(sent.stream).toBe('pc');
        expect(sent.meetingId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
        expect(
          await running.evaluate(() => (globalThis as { __howdunnitSttGrants?: string[] }).__howdunnitSttGrants ?? []),
        ).toEqual(server.passes);
        // The pass goes to the speech service and nowhere a page can read.
        for (const page of [main, bar]) {
          const text = await page.evaluate(() => document.body.innerText);
          for (const pass of server.passes) expect(text).not.toContain(pass);
        }
        // A typed answer on the bar has the notice and the thumbs too.
        await bar.getByTestId('ask-open').click();
        await bar.getByTestId('ask-input').fill('Where do we claim jobs from the queue?');
        await bar.getByTestId('ask-submit').click();
        await expect(bar.getByTestId('answer-text')).toContainText('Answer through the account server.', {
          timeout: 30_000,
        });
        await expect(bar.getByText('Answers are written by AI and can be wrong.')).toBeVisible();
        await expect(bar.getByRole('button', { name: 'Good answer' })).toHaveAttribute('aria-pressed', 'false');
        await expect(bar.getByRole('button', { name: 'Bad answer' })).toBeEnabled();
        //SHOT-BAR
        await pressEnd(bar);
        await expectMeetingOver(running, main);
      });

      await test.step('listening paused on the server: the start ends with the sentence for that code', async () => {
        server.setListenRefusal('listening_paused');
        await openStartScreen(main);
        await main.getByTestId('meeting-agree').click();
        await expectMeetingOver(running, main, { withReason: true });
        expect((await main.evaluate(() => window.howdunnit.meetingStatus())).message).toBe(
          LISTEN_SENTENCES.listening_paused,
        );
        await expect(main.getByText(LISTEN_SENTENCES.listening_paused).first()).toBeVisible();
        server.setListenRefusal(null);
      });

      await test.step('what the app sent: the issued token on every call to the server, and nothing elsewhere', async () => {
        const calls = server.to('/v1/messages');
        expect(calls.length).toBeGreaterThanOrEqual(1);
        expect(server.to('/app/account').length).toBeGreaterThan(0); // the loop below is not empty
        for (const r of [
          ...calls,
          ...server.to('/app/account'),
          ...server.to('/listen/token'),
          ...server.to('/listen/minute'),
          ...server.to('/app/feedback'),
        ])
          expect(r.apiKey, `${r.method} ${r.path}`).toBe(server.token);
        // The fake records every request it gets. The answer on screen is its own fixed text, so the provider call went to it and to no other
        // host. The limit: a request that went somewhere else would not show here, as the main process's own fetch is not watched.
        for (const r of server.requests)
          expect([
            '/app/sign-in',
            '/app/token',
            '/app/account',
            '/v1/messages',
            '/v1/models',
            '/listen/token',
            '/listen/minute',
            '/app/feedback',
          ]).toContain(r.path);
      });
    } finally {
      // The server and the folder go whatever the app's close does.
      await Promise.allSettled([server.close(), app?.close()]);
      removeTempDir(base);
    }
  });

  test('Store flavour: first run opens on the film-strip page; Sign in, Create account and the code lead home with answers on the account', async () => {
    test.setTimeout(180_000);
    const server: FakeAccountServer = await startFakeAccountServer();
    const base = tempDir('howdunnit-account-setup-');
    let app: ElectronApplication | undefined;
    try {
      const userData = join(base, 'userData');
      mkdirSync(userData, { recursive: true });
      app = await launchApp(
        userData,
        { HOWDUNNIT_E2E: '1', HOWDUNNIT_E2E_OPEN_EXTERNAL: 'capture', HOWDUNNIT_SERVER_URL: server.url },
        storeMain,
      );
      const running: ElectronApplication = app;
      const main = await mainPage(running);
      expect((await main.evaluate(() => window.howdunnit.settingsGet())).setupDone).toBe(false);
      await expect(main.getByTestId('welcome-create')).toBeVisible();
      await expect(main.getByTestId('welcome-sign-in')).toBeVisible();
      await expect(main.getByTestId('welcome-own-keys')).toBeVisible();

      await test.step('Sign in opens the sign-in page and the panel stands in place on the same page; Back returns to the buttons', async () => {
        await main.getByTestId('welcome-sign-in').click();
        const [url] = await openedPages(running, 1);
        expect(`${url!.origin}${url!.pathname}`).toBe(`${server.url}/app/sign-in`);
        expect(url!.searchParams.has('mode')).toBe(false);
        await expect(main.getByLabel('Paste code')).toBeVisible();
        await expect(main.getByRole('button', { name: 'Open the sign-in page again' })).toBeFocused();
        await expect(main.getByTestId('welcome-create')).toHaveCount(0);
        await main.getByTestId('welcome-back').click();
        await expect(main.getByTestId('welcome-create')).toBeVisible();
        await expect(main.getByTestId('welcome-sign-in')).toBeFocused();
      });

      let challenge = '';
      await test.step('Create account opens the same page asking to read as sign-up', async () => {
        await main.getByTestId('welcome-create').click();
        const pages = await openedPages(running, 2);
        const url = pages[1]!;
        expect(`${url.origin}${url.pathname}`).toBe(`${server.url}/app/sign-in`);
        expect(url.searchParams.get('mode')).toBe('sign-up');
        challenge = url.searchParams.get('challenge')!;
      });

      await test.step('the pasted code signs in; no confirmation, and the app lands on the empty home', async () => {
        await main.getByLabel('Paste code').fill(server.mintCode(challenge));
        await main.getByRole('button', { name: 'Use code' }).click();
        await expect(main.getByTestId('home-empty')).toBeVisible({ timeout: 30_000 });
        await expect(main.getByTestId('connect-project')).toBeVisible();
        await expect(main.getByRole('dialog')).toHaveCount(0);
        const settings = await main.evaluate(() => window.howdunnit.settingsGet());
        expect(settings.setupDone).toBe(true);
        expect(settings.llm.provider).toBe('howdunnit');
      });
    } finally {
      await Promise.allSettled([server.close(), app?.close()]);
      removeTempDir(base);
    }
  });

  test('Store flavour: a pending account also lands home with answers on the account', async () => {
    test.setTimeout(120_000);
    const server: FakeAccountServer = await startFakeAccountServer('person@example.test', 'pending');
    const base = tempDir('howdunnit-account-pending-');
    let app: ElectronApplication | undefined;
    try {
      const userData = join(base, 'userData');
      mkdirSync(userData, { recursive: true });
      app = await launchApp(
        userData,
        { HOWDUNNIT_E2E: '1', HOWDUNNIT_E2E_OPEN_EXTERNAL: 'capture', HOWDUNNIT_SERVER_URL: server.url },
        storeMain,
      );
      const main = await mainPage(app);
      await main.getByTestId('welcome-create').click();
      const [url] = await openedPages(app, 1);
      await main.getByLabel('Paste code').fill(server.mintCode(url!.searchParams.get('challenge')!));
      await main.getByRole('button', { name: 'Use code' }).click();
      await expect(main.getByTestId('home-empty')).toBeVisible({ timeout: 30_000 });
      await expect(main.getByTestId('connect-project')).toBeVisible();
      await expect(main.getByRole('dialog')).toHaveCount(0);
      await expect(main.getByText('not open yet')).toHaveCount(0);
      const settings = await main.evaluate(() => window.howdunnit.settingsGet());
      expect(settings.setupDone).toBe(true);
      expect(settings.llm.provider).toBe('howdunnit');
    } finally {
      await Promise.allSettled([server.close(), app?.close()]);
      removeTempDir(base);
    }
  });

  /** Signs a new account in through the welcome page's pasted-code path; the app lands on the empty home. */
  async function signInNewAccount(app: ElectronApplication, main: Page, server: FakeAccountServer): Promise<void> {
    await main.getByTestId('welcome-create').click();
    const [url] = await openedPages(app, 1);
    await main.getByLabel('Paste code').fill(server.mintCode(url!.searchParams.get('challenge')!));
    await main.getByRole('button', { name: 'Use code' }).click();
    await expect(main.getByTestId('home-empty')).toBeVisible({ timeout: 30_000 });
  }

  const PLAN_ENV = (server: FakeAccountServer, fx: { claudeDir: string; project: string }): Record<string, string> => ({
    HOWDUNNIT_E2E: '1',
    HOWDUNNIT_E2E_OPEN_EXTERNAL: 'capture',
    HOWDUNNIT_E2E_PICK_FOLDER: fx.project,
    HOWDUNNIT_SERVER_URL: server.url,
    CLAUDE_CONFIG_DIR: fx.claudeDir,
  });

  test('Store flavour: a pending account presses Prepare, chooses a plan, pays in the browser, and the prepare goes on by itself', async () => {
    test.setTimeout(240_000);
    const server: FakeAccountServer = await startFakeAccountServer('person@example.test', 'pending');
    const base = tempDir('howdunnit-account-plan-');
    let app: ElectronApplication | undefined;
    try {
      const fx = createFixtureProject(join(base, 'fixture'));
      const userData = join(base, 'userData');
      mkdirSync(userData, { recursive: true });
      app = await launchApp(userData, PLAN_ENV(server, fx), storeMain);
      const running: ElectronApplication = app;
      const main = await mainPage(running);
      await signInNewAccount(running, main, server);

      await test.step('Prepare project on a pending account opens the plan step and reads nothing', async () => {
        await main.getByTestId('connect-project').click();
        await expect(main.getByTestId('prepare-sheet')).toBeVisible();
        await main.getByTestId('prepare-project').click();
        const dialog = main.getByRole('dialog', { name: 'Choose a plan' });
        await expect(dialog).toBeVisible();
        await expect(dialog.getByRole('heading', { name: 'Choose a plan' })).toBeFocused();
        for (const name of ['Choose Starter', 'Choose Pro', 'Choose Power'])
          await expect(dialog.getByRole('button', { name })).toBeVisible();
        expect(server.to('/app/plans')).toHaveLength(1);
        expect(server.to('/v1/messages')).toHaveLength(0); // nothing was sent to a model
        await expect(main.getByTestId('prepare-sheet')).toHaveCount(0);
      });

      await test.step('Monthly shows the monthly price from the server; Yearly shows it per month with the year beside it', async () => {
        const dialog = main.getByRole('dialog', { name: 'Choose a plan' });
        await expect(dialog.getByRole('button', { name: 'Monthly' })).toHaveAttribute('aria-pressed', 'true');
        await expect(dialog.getByText('$24 a month', { exact: true })).toBeVisible();
        await expect(dialog.getByText('$119 a month', { exact: true })).toBeVisible();
        await expect(dialog.getByText('4 hours of meetings a month')).toBeVisible();
        //SHOT-PLAN-MONTH
        await dialog.getByRole('button', { name: 'Yearly' }).click();
        await expect(dialog.getByRole('button', { name: 'Yearly' })).toHaveAttribute('aria-pressed', 'true');
        await expect(dialog.getByText('$19 a month, billed $228 a year')).toBeVisible();
        await expect(dialog.getByText('$49 a month, billed $588 a year')).toBeVisible();
        //SHOT-PLAN-YEAR
      });

      await test.step('Choose Pro opens the payment page; the step waits, and the payment landing carries the prepare on', async () => {
        const dialog = main.getByRole('dialog', { name: 'Choose a plan' });
        await dialog.getByRole('button', { name: 'Choose Pro' }).click();
        const waiting = main.getByRole('dialog', { name: 'Waiting for your payment' });
        await expect(waiting).toBeVisible();
        await expect(
          waiting.getByText('Finish paying in your browser. Howdunnit carries on when the payment arrives.'),
        ).toBeVisible();
        await expect(waiting.getByRole('button', { name: 'Cancel' })).toBeVisible();
        //SHOT-WAITING
        const [, checkout] = await openedPages(running, 2);
        expect(checkout!.protocol).toBe('https:');
        expect(checkout!.hostname).toBe('checkout.creem.io'); // captured: no browser was opened
        const [asked] = server.to('/app/checkout');
        expect(JSON.parse(asked!.body)).toEqual({ plan: 'pro', period: 'year' });
        expect(asked!.apiKey).toBe(server.token);
        // The fake account is paid for as the checkout is made; the app notices on its next read.
        await expect(waiting).toHaveCount(0, { timeout: 30_000 });
        await expect(main.getByTestId('card-status')).toHaveText('Ready', { timeout: 120_000 });
        expect(server.to('/app/account').length).toBeGreaterThan(1); // it kept reading while it waited
      });

      await test.step('Settings shows the plan, when it renews, and Manage billing opens the billing page', async () => {
        await main.getByTestId('open-settings').click();
        await expect(main.getByTestId('settings-view')).toBeVisible();
        await expect(main.getByTestId('plan-meters').getByRole('heading', { name: 'Pro' })).toBeVisible();
        await expect(main.getByTestId('plan-billing')).toHaveText('Renews on 14 January 2027');
        await expect(main.getByRole('button', { name: 'Choose a plan' })).toHaveCount(0);
        //SHOT-SETTINGS-FUNDED
        await main.getByRole('button', { name: 'Manage billing' }).click();
        const pages = await openedPages(running, 3);
        expect(pages[2]!.hostname).toBe('www.creem.io');
        expect(server.to('/app/billing')).toHaveLength(1);
      });
    } finally {
      await Promise.allSettled([server.close(), app?.close()]);
      removeTempDir(base);
    }
  });

  test('Store flavour: Settings offers Choose a plan to a pending account; a refused checkout says why; Cancel leaves; paying shows the plan', async () => {
    test.setTimeout(180_000);
    const server: FakeAccountServer = await startFakeAccountServer('person@example.test', 'pending');
    server.setAutoPay(false);
    const base = tempDir('howdunnit-account-plan-settings-');
    let app: ElectronApplication | undefined;
    try {
      const fx = createFixtureProject(join(base, 'fixture'));
      const userData = join(base, 'userData');
      mkdirSync(userData, { recursive: true });
      app = await launchApp(userData, PLAN_ENV(server, fx), storeMain);
      const running: ElectronApplication = app;
      const main = await mainPage(running);
      await signInNewAccount(running, main, server);
      await main.getByTestId('open-settings').click();
      await expect(main.getByTestId('settings-view')).toBeVisible();

      await test.step('a pending account is not called active, and Choose a plan opens the plan step', async () => {
        await expect(main.getByText('Account: No plan yet')).toBeVisible();
        await expect(main.getByText('Account: Active')).toHaveCount(0);
        await expect(main.getByRole('button', { name: 'Manage billing' })).toHaveCount(0);
        //SHOT-SETTINGS-PENDING
        await main.getByRole('button', { name: 'Choose a plan' }).click();
        await expect(main.getByRole('dialog', { name: 'Choose a plan' })).toBeVisible();
      });

      await test.step('a checkout the server refuses shows its sentence, opens no page, and starts no wait', async () => {
        server.setCheckoutRefusal('already_subscribed');
        const dialog = main.getByRole('dialog', { name: 'Choose a plan' });
        await dialog.getByRole('button', { name: 'Choose Starter' }).click();
        await expect(dialog.getByRole('alert')).toHaveText(PAYMENT_SENTENCES.already_subscribed);
        await expect(main.getByRole('dialog', { name: 'Waiting for your payment' })).toHaveCount(0);
        expect(await openedPages(running, 1)).toHaveLength(1); // only the sign-in page
        server.setCheckoutRefusal(null);
      });

      await test.step('Escape leaves the step and focus returns to Choose a plan', async () => {
        await main.keyboard.press('Escape');
        await expect(main.getByRole('dialog', { name: 'Choose a plan' })).toHaveCount(0);
        await expect(main.getByRole('button', { name: 'Choose a plan' })).toBeFocused();
      });

      await test.step('Cancel while waiting goes back to the plans; the payment landing later is shown in Settings', async () => {
        await main.getByRole('button', { name: 'Choose a plan' }).click();
        const dialog = main.getByRole('dialog', { name: 'Choose a plan' });
        await dialog.getByRole('button', { name: 'Choose Starter' }).click();
        const waiting = main.getByRole('dialog', { name: 'Waiting for your payment' });
        await expect(waiting).toBeVisible();
        await waiting.getByRole('button', { name: 'Cancel' }).click();
        await expect(main.getByRole('dialog', { name: 'Choose a plan' })).toBeVisible();
        await main
          .getByRole('dialog', { name: 'Choose a plan' })
          .getByRole('button', { name: 'Choose Starter' })
          .click();
        await expect(main.getByRole('dialog', { name: 'Waiting for your payment' })).toBeVisible();
        server.pay();
        await expect(main.getByRole('dialog')).toHaveCount(0, { timeout: 30_000 });
        await expect(main.getByTestId('plan-meters').getByRole('heading', { name: 'Starter' })).toBeVisible();
        await expect(main.getByRole('button', { name: 'Choose a plan' })).toHaveCount(0);
        await expect(main.getByRole('button', { name: 'Manage billing' })).toBeFocused();
      });
    } finally {
      await Promise.allSettled([server.close(), app?.close()]);
      removeTempDir(base);
    }
  });

  test('Store flavour: a refused code ends the sign-in in plain view and Create account starts a new one', async () => {
    test.setTimeout(180_000);
    const server: FakeAccountServer = await startFakeAccountServer();
    const base = tempDir('howdunnit-account-refused-');
    let app: ElectronApplication | undefined;
    try {
      const userData = join(base, 'userData');
      mkdirSync(userData, { recursive: true });
      app = await launchApp(
        userData,
        { HOWDUNNIT_E2E: '1', HOWDUNNIT_E2E_OPEN_EXTERNAL: 'capture', HOWDUNNIT_SERVER_URL: server.url },
        storeMain,
      );
      const running: ElectronApplication = app;
      const main = await mainPage(running);
      await main.getByTestId('welcome-create').click();
      await openedPages(running, 1);
      await expect(main.getByRole('button', { name: 'Open the sign-in page again' })).toBeFocused();
      await expect(main.getByText('Finish signing in in your browser.')).toBeVisible();

      await test.step('a refused code: no waiting line, no Paste code, Create account is back and has focus', async () => {
        await main.getByLabel('Paste code').fill('0123456789abcdef0123456789abcdef');
        await main.getByRole('button', { name: 'Use code' }).click();
        const create = main.getByRole('button', { name: 'Create account' });
        await expect(create).toBeVisible({ timeout: 30_000 });
        await expect(create).toBeFocused();
        await expect(main.getByRole('alert')).toContainText('Create account again');
        await expect(main.getByText('Finish signing in in your browser.')).toHaveCount(0);
        await expect(main.getByLabel('Paste code')).toHaveCount(0);
        await expect(main.getByRole('button', { name: 'Use code' })).toHaveCount(0);
        await expect(main.getByTestId('welcome-back')).toBeVisible();
      });

      await test.step('Create account starts a new sign-in, and its code lands on the empty home', async () => {
        await main.getByRole('button', { name: 'Create account' }).click();
        await pasteCodeForPage(running, main, server, 2);
        await expect(main.getByTestId('home-empty')).toBeVisible({ timeout: 30_000 });
      });
    } finally {
      await Promise.allSettled([server.close(), app?.close()]);
      removeTempDir(base);
    }
  });

  test('Store flavour: first run with a stopped account offers own keys or Sign out; a paused service lands home', async () => {
    test.setTimeout(180_000);
    const stoppedServer: FakeAccountServer = await startFakeAccountServer('person@example.test', 'stopped');
    const base = tempDir('howdunnit-account-stopped-');
    let app: ElectronApplication | undefined;
    try {
      const userData = join(base, 'userData');
      mkdirSync(userData, { recursive: true });
      app = await launchApp(
        userData,
        { HOWDUNNIT_E2E: '1', HOWDUNNIT_E2E_OPEN_EXTERNAL: 'capture', HOWDUNNIT_SERVER_URL: stoppedServer.url },
        storeMain,
      );
      const running: ElectronApplication = app;
      const main = await mainPage(running);
      await main.getByTestId('welcome-sign-in').click();
      await pasteCodeForPage(running, main, stoppedServer, 1);
      const stopped = main.getByTestId('welcome-stopped');
      await expect(stopped.getByRole('button', { name: 'Sign out' })).toBeVisible({ timeout: 30_000 });
      await expect(stopped.getByRole('button', { name: 'Use your own API keys' })).toBeFocused();
      await expect(main.getByRole('button', { name: 'Use Howdunnit account for answers' })).toHaveCount(0);
      await stopped.getByRole('button', { name: 'Sign out' }).click();
      await expect(main.getByTestId('welcome-sign-in')).toBeVisible();
      expect((await main.evaluate(() => window.howdunnit.accountStatus())).signedIn).toBe(false);
    } finally {
      await Promise.allSettled([stoppedServer.close(), app?.close()]);
      removeTempDir(base);
    }

    const pausedServer: FakeAccountServer = await startFakeAccountServer();
    pausedServer.setPaused(true);
    const base2 = tempDir('howdunnit-account-paused-');
    let app2: ElectronApplication | undefined;
    try {
      const userData = join(base2, 'userData');
      mkdirSync(userData, { recursive: true });
      app2 = await launchApp(
        userData,
        { HOWDUNNIT_E2E: '1', HOWDUNNIT_E2E_OPEN_EXTERNAL: 'capture', HOWDUNNIT_SERVER_URL: pausedServer.url },
        storeMain,
      );
      const running: ElectronApplication = app2;
      const main = await mainPage(running);
      await main.getByTestId('welcome-sign-in').click();
      await pasteCodeForPage(running, main, pausedServer, 1);
      await expect(main.getByTestId('home-empty')).toBeVisible({ timeout: 30_000 });
      await expect(main.getByTestId('home-empty').getByTestId('account-banner')).toHaveAttribute(
        'data-block',
        'paused',
      );
      expect((await main.evaluate(() => window.howdunnit.settingsGet())).setupDone).toBe(true);
    } finally {
      await Promise.allSettled([pausedServer.close(), app2?.close()]);
      removeTempDir(base2);
    }
  });

  /** Pastes the code for the sign-in page the app opened last, once `count` pages have been opened. */
  async function pasteCodeForPage(
    app: ElectronApplication,
    main: Page,
    server: FakeAccountServer,
    count: number,
  ): Promise<void> {
    const pages = await openedPages(app, count);
    const challenge = pages[count - 1]!.searchParams.get('challenge')!;
    await main.getByLabel('Paste code').fill(server.mintCode(challenge));
    await main.getByRole('button', { name: 'Use code' }).click();
  }

  /** Settings, Answers: Sign out, then back to Home. */
  async function signOutInSettings(main: Page): Promise<void> {
    await main.getByTestId('open-settings').click();
    await expect(main.getByTestId('settings-view')).toBeVisible();
    await main.getByRole('button', { name: 'Sign out' }).click();
    await expect(main.getByRole('button', { name: 'Sign in' })).toBeFocused();
    await main.getByTestId('go-home').click();
  }

  test('Store flavour: signed out with no project, Home is the welcome page, and signing in there lands on the empty home', async () => {
    test.setTimeout(180_000);
    const server: FakeAccountServer = await startFakeAccountServer();
    const base = tempDir('howdunnit-account-home-empty-');
    let app: ElectronApplication | undefined;
    try {
      const userData = join(base, 'userData');
      mkdirSync(userData, { recursive: true });
      app = await launchApp(
        userData,
        { HOWDUNNIT_E2E: '1', HOWDUNNIT_E2E_OPEN_EXTERNAL: 'capture', HOWDUNNIT_SERVER_URL: server.url },
        storeMain,
      );
      const running: ElectronApplication = app;
      const main = await mainPage(running);
      await main.getByTestId('welcome-sign-in').click();
      await pasteCodeForPage(running, main, server, 1);
      await expect(main.getByTestId('home-empty')).toBeVisible({ timeout: 30_000 });

      await test.step('Sign out in Settings, then Home offers Create account and Sign in, not Connect a project', async () => {
        await signOutInSettings(main);
        await expect(main.getByTestId('home-welcome')).toBeVisible();
        await expect(main.getByRole('button', { name: 'Create account' })).toBeVisible();
        await expect(main.getByRole('button', { name: 'Sign in' })).toBeVisible();
        await expect(main.getByTestId('connect-project')).toHaveCount(0);
      });

      await test.step('Sign in there signs in in place and the page becomes the empty home', async () => {
        await main.getByRole('button', { name: 'Sign in' }).click();
        await pasteCodeForPage(running, main, server, 2);
        await expect(main.getByTestId('home-empty')).toBeVisible({ timeout: 30_000 });
        await expect(main.getByTestId('connect-project')).toBeVisible();
        await expect(main.getByTestId('home-welcome')).toHaveCount(0);
        expect((await main.evaluate(() => window.howdunnit.settingsGet())).llm.provider).toBe('howdunnit');
      });
    } finally {
      await Promise.allSettled([server.close(), app?.close()]);
      removeTempDir(base);
    }
  });

  test('Store flavour: Home with a project follows the account: signed out, a session the server ended, stopped, paused', async () => {
    test.setTimeout(240_000);
    const server: FakeAccountServer = await startFakeAccountServer();
    const base = tempDir('howdunnit-account-home-list-');
    let app: ElectronApplication | undefined;
    try {
      const fx = createFixtureProject(join(base, 'fixture'));
      const userData = join(base, 'userData');
      mkdirSync(userData, { recursive: true });
      app = await launchApp(
        userData,
        {
          HOWDUNNIT_E2E: '1',
          HOWDUNNIT_E2E_OPEN_EXTERNAL: 'capture',
          HOWDUNNIT_E2E_PICK_FOLDER: fx.project,
          HOWDUNNIT_SERVER_URL: server.url,
          CLAUDE_CONFIG_DIR: fx.claudeDir,
        },
        storeMain,
      );
      const running: ElectronApplication = app;
      const main = await mainPage(running);
      await indexFixture(main);
      const banner = main.getByTestId('home').getByTestId('account-banner');
      const start = main.getByTestId('start-meeting').first();

      await test.step('sign in through Settings and switch answers to the account', async () => {
        await main.getByTestId('open-settings').click();
        await main.getByTestId('llm-provider').selectOption({ label: 'Howdunnit account' });
        await main.getByRole('button', { name: 'Sign in' }).click();
        await pasteCodeForPage(running, main, server, 1);
        await expect(main.getByText(server.email)).toBeVisible({ timeout: 30_000 });
        await main.getByRole('button', { name: 'Use Howdunnit account for answers' }).click();
        await main
          .getByRole('dialog', { name: 'Use Howdunnit account' })
          .getByRole('button', { name: 'Use Howdunnit account' })
          .click();
        await expect.poll(() => focusedName(main)).toBe('Sign out');
        await main.getByTestId('go-home').click();
        await expect(main.getByTestId('project-card')).toBeVisible();
        await expect(banner).toHaveCount(0);
        await expect(start).toBeEnabled();
      });

      await test.step('a stopped account: one banner with its way out, and the card greyed', async () => {
        server.setAccountStatus('stopped');
        await reopenHome(main);
        await expect(banner).toHaveAttribute('data-block', 'stopped');
        await expect(main.getByRole('button', { name: 'Use your own API keys' })).toBeVisible();
        await expect(start).toBeDisabled();
        // Settings says the same and offers the way out; the provider list then shows what answers use until the account is switched back.
        await main.getByTestId('open-settings').click();
        const answers = main.getByTestId('settings-answers');
        await expect(answers.getByRole('button', { name: 'Use your own API keys' })).toBeVisible();
        await expect(answers).not.toContainText('Answers use this account.');
        await answers.getByRole('button', { name: 'Use your own API keys' }).click();
        await expect(main.getByTestId('key-input-anthropic')).toBeVisible();
        await expect(main.getByTestId('llm-provider')).toHaveValue('anthropic');
        server.setAccountStatus('active');
        await main.getByTestId('llm-provider').selectOption({ label: 'Howdunnit account' });
        await expect(main.getByTestId('provider-in-use-note')).toHaveText('Answers still use Anthropic (Claude).');
        await main.getByRole('button', { name: 'Use Howdunnit account for answers' }).click();
        await main
          .getByRole('dialog', { name: 'Use Howdunnit account' })
          .getByRole('button', { name: 'Use Howdunnit account' })
          .click();
        await expect(main.getByTestId('provider-in-use-note')).toHaveCount(0);
        await main.getByTestId('go-home').click();
        await expect(banner).toHaveCount(0);
      });

      await test.step('a paused service: the banner says so, and Try again clears it once the pause is over', async () => {
        server.setPaused(true);
        await reopenHome(main);
        await expect(banner).toHaveAttribute('data-block', 'paused');
        await expect(start).toBeDisabled();
        server.setPaused(false);
        await main.getByRole('button', { name: 'Try again' }).click();
        await expect(banner).toHaveCount(0);
        await expect(start).toBeEnabled();
      });

      await test.step('a session the server ended: the next refused question flips Home to signed out by itself', async () => {
        await showAsk(main); // already open when the server ends the session: nothing on screen knows yet
        server.endSession();
        // Whichever request reaches the server first is refused and flips the view; the question may already be greyed out by then.
        await main
          .getByTestId('ask-input')
          .fill('Where do we claim jobs from the queue?', { timeout: 5_000 })
          .catch(() => undefined);
        await main
          .getByTestId('ask-submit')
          .click({ timeout: 5_000 })
          .catch(() => undefined);
        await expect(main.getByTestId('ask-view').getByTestId('account-banner')).toHaveAttribute(
          'data-block',
          'signed-out',
          { timeout: 30_000 },
        );
        // The refusal is the banner alone: no second, red line in the answer area; focus is on the banner's Sign in.
        await expect(main.getByTestId('ask-view').getByRole('alert')).toHaveCount(0);
        await expect(main.getByTestId('ask-view').getByRole('button', { name: 'Sign in' })).toBeFocused();
        // Back on Home the card waits for a sign-in too: Ask cannot be reopened until then.
        await main.getByTestId('go-home').click();
        await expect(banner).toHaveAttribute('data-block', 'signed-out');
        await expect(start).toBeDisabled();
        await expect(main.getByTestId('ask-project-link').first()).toBeDisabled();
        // Connect new project waits too, and points at the banner as its reason.
        await expect(main.getByTestId('connect-project')).toBeDisabled();
        await expect(main.getByTestId('connect-project')).toHaveAccessibleDescription(/\S/);
        expect((await main.evaluate(() => window.howdunnit.accountStatus())).signedIn).toBe(false);
      });

      await test.step('Sign in in the banner signs in in place: nothing navigates, and the card works again', async () => {
        await banner.getByRole('button', { name: 'Sign in' }).click();
        await pasteCodeForPage(running, main, server, 2);
        await expect(banner).toHaveCount(0, { timeout: 30_000 });
        await expect(main.getByTestId('project-card')).toBeVisible();
        await expect(start).toBeEnabled();
        await expect(start).toBeFocused();
        // The Ask view carries nothing of the signed-out state over: no error line under the working field.
        await showAsk(main);
        await expect(main.getByTestId('ask-input')).toBeEnabled();
        await expect(main.getByTestId('ask-view').getByRole('alert')).toHaveCount(0);
        await main.getByTestId('ask-back-home').click();
      });

      await test.step('Sign out in Settings, then Home shows the same signed-out banner', async () => {
        await signOutInSettings(main);
        await expect(banner).toHaveAttribute('data-block', 'signed-out');
        await expect(main.getByRole('button', { name: 'Use your own API keys' })).toBeVisible();
        await expect(main.getByTestId('open-settings-key')).toHaveCount(0);
        await expect(start).toBeDisabled();
      });
    } finally {
      await Promise.allSettled([server.close(), app?.close()]);
      removeTempDir(base);
    }
  });

  test('Store flavour: "Use your own API keys" leads to the provider list without the account and a key field', async () => {
    test.setTimeout(120_000);
    const server: FakeAccountServer = await startFakeAccountServer();
    const base = tempDir('howdunnit-account-keys-');
    let app: ElectronApplication | undefined;
    try {
      const userData = join(base, 'userData');
      mkdirSync(userData, { recursive: true });
      app = await launchApp(
        userData,
        { HOWDUNNIT_E2E: '1', HOWDUNNIT_E2E_OPEN_EXTERNAL: 'capture', HOWDUNNIT_SERVER_URL: server.url },
        storeMain,
      );
      const main = await mainPage(app);
      await main.getByTestId('welcome-own-keys').click();
      await expect(main.getByRole('heading', { name: "One key and you're in." })).toBeVisible();
      const provider = main.getByTestId('llm-provider');
      await expect(provider).toBeVisible();
      await expect(provider.locator('option', { hasText: 'Howdunnit account' })).toHaveCount(0);
      await expect(main.getByTestId('key-input-anthropic')).toBeVisible();
      await expect(main.getByTestId('setup-back-welcome')).toBeVisible();
    } finally {
      await Promise.allSettled([server.close(), app?.close()]);
      removeTempDir(base);
    }
  });

  test('GitHub flavour: no account in Settings, and a keyed provider answers with the server stopped', async () => {
    test.setTimeout(180_000);
    const server = await startFakeAccountServer();
    const stoppedUrl = server.url;
    await server.close(); // stopped: nothing listens at the address the app is told
    const base = tempDir('howdunnit-github-');
    let app: ElectronApplication | undefined;
    try {
      const fx = createFixtureProject(join(base, 'fixture'));
      const userData = join(base, 'userData');
      mkdirSync(userData, { recursive: true });
      app = await launchApp(userData, {
        HOWDUNNIT_E2E: '1',
        HOWDUNNIT_E2E_OPEN_EXTERNAL: 'capture',
        HOWDUNNIT_E2E_PICK_FOLDER: fx.project,
        HOWDUNNIT_SERVER_URL: stoppedUrl,
        CLAUDE_CONFIG_DIR: fx.claudeDir,
      });
      const running: ElectronApplication = app;
      const main = await mainPage(running);
      await storeDummyKey(main);
      await indexFixture(main);

      await test.step('Settings lists no Howdunnit account, and the main process has none', async () => {
        const providers = await main.evaluate(() => window.howdunnit.providersList());
        expect(providers.llm.map((p) => p.id)).not.toContain('howdunnit');
        await main.getByTestId('open-settings').click();
        await expect(main.getByTestId('settings-view')).toBeVisible();
        await expect(main.getByTestId('llm-provider').locator('option', { hasText: 'Howdunnit account' })).toHaveCount(
          0,
        );
        await expect(main.getByRole('button', { name: 'Sign in' })).toHaveCount(0);
        const refused = await main.evaluate(() =>
          window.howdunnit.accountStatus().then(
            () => 'answered',
            () => 'refused',
          ),
        );
        expect(refused).toBe('refused');
        const opened = await running.evaluate(
          () => (globalThis as { __howdunnitOpenedUrls?: string[] }).__howdunnitOpenedUrls?.length,
        );
        expect(opened).toBe(0);
        await main.getByTestId('go-home').click();
      });

      await test.step('the typed flow answers as before', async () => {
        await showAsk(main);
        await main.getByTestId('ask-input').fill('Where do we claim jobs from the queue?');
        await main.getByTestId('ask-submit').click();
        await expect(main.getByTestId('answer-text')).toContainText('Fake answer from Project note:', {
          timeout: 30_000,
        });
        await expect(main.getByTestId('source-file').first()).toHaveText(/^src\//);
      });

      await test.step('with own keys the answer has no thumbs and no AI notice', async () => {
        await expect(main.getByRole('button', { name: 'Good answer' })).toHaveCount(0);
        await expect(main.getByRole('button', { name: 'Bad answer' })).toHaveCount(0);
        await expect(main.getByText('Answers are written by AI and can be wrong.')).toHaveCount(0);
        expect(server.to('/app/feedback')).toHaveLength(0);
      });
    } finally {
      await Promise.allSettled([app?.close()]);
      removeTempDir(base);
    }
  });
});
