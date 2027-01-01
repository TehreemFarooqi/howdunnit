// The Howdunnit account, on the built app. The Store flavour is a build of its own (out-store/, made by global-setup.ts) pointed at a fake
// account server on 127.0.0.1: sign in through the pasted-code path, prepare a project and get one typed answer, with answers on the
// account from the first start (it is the Store build's only provider). The GitHub flavour (out/) shows no account and answers on a keyed provider with the server stopped.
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
  connectFixture,
  indexFixture,
  prepareFixture,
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
import { accountSentence, dayOf, LISTEN_SENTENCES } from '../../src/shared/account-reasons';
import { billingLineOf } from '../../src/renderer/app/settings/plan-meters';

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

  const focusedName = (page: Page): Promise<string> =>
    page.evaluate(() => (document.activeElement as HTMLElement | null)?.textContent?.trim() ?? '');

  test('Store flavour: sign in with a pasted code, prepare a project, get one answer through the account', async () => {
    test.setTimeout(240_000);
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
          // A pause after silence short enough to wait for, and long enough not to fall into the other steps.
          HOWDUNNIT_E2E_PAUSE_MS: '20000',
          HOWDUNNIT_E2E_PAUSE_NO_MIC_MS: '20000',
          HOWDUNNIT_E2E_PAUSE_END_MS: '600000',
        },
        storeMain,
      );
      const running: ElectronApplication = app;
      const main = await mainPage(running);
      // First-run setup is done; answers are on the account from the first start, as in every Store install. Nobody is signed in yet, so
      // there is no project to connect: that comes after the sign-in.
      await main.evaluate(() => window.howdunnit.settingsSet({ setupDone: true }));

      await test.step('Settings lists the account; Sign in opens the sign-in page with a challenge', async () => {
        await main.getByTestId('open-settings').click();
        await expect(main.getByTestId('settings-view')).toBeVisible();
        await expect(main.getByTestId('llm-provider')).toHaveCount(0); // the Store build lists no providers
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

      await test.step('answers are on the account already: nothing offers a switch or an own key', async () => {
        expect((await main.evaluate(() => window.howdunnit.settingsGet())).llm.provider).toBe('howdunnit');
        await expect(main.getByRole('button', { name: 'Use Howdunnit account for answers' })).toHaveCount(0);
        await expect(main.getByRole('button', { name: 'Use your own API keys' })).toHaveCount(0);
        await expect(main.getByRole('dialog')).toHaveCount(0);
        expect(
          await main.evaluate(() => Object.keys(window.howdunnit).filter((k) => /accountUse|accountHosted/.test(k))),
        ).toEqual([]);
      });

      await test.step('Settings draws the plan meters for an active account, by role and name', async () => {
        const meters = main.getByRole('meter');
        await expect(meters).toHaveCount(3);
        for (const name of ['Meeting time', 'Typed questions', 'Projects'])
          await expect(main.getByRole('meter', { name })).toBeVisible();
        await expect(main.getByRole('meter', { name: 'Projects' })).toHaveAttribute('aria-valuemax', '2');
        server.setUsage({ meetingMinutes: 240 });
        await main.reload(); // the panel reads the status from the server on load
        await main.getByTestId('open-settings').click();
        await expect(main.getByTestId('settings-view')).toBeVisible();
        await expect(main.getByRole('meter', { name: 'Meeting time' })).toHaveAttribute('aria-valuenow', '240');
        await expect(main.getByTestId('plan-meters').getByRole('alert')).toHaveCount(0); // a full meter is not an alarm
        server.setUsage({ meetingMinutes: 0 });
      });

      await test.step('the project is connected and prepared through the account', async () => {
        await main.getByTestId('go-home').click();
        await connectFixture(main, 'build-default');
        await prepareFixture(main);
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

      await test.step('a question asked after a pause goes out on the connection the last one used', async () => {
        const before = server.to('/v1/messages').length;
        await main.waitForTimeout(5_000); // Node's fetch gives an idle connection up after 4 s
        await main.getByTestId('ask-input').fill('Where do we claim jobs from the queue?');
        await main.getByTestId('ask-submit').click();
        await expect.poll(() => server.to('/v1/messages').length, { timeout: 30_000 }).toBe(before + 1);
        const [last, now] = server.to('/v1/messages').slice(-2);
        expect(now!.connection).toBe(last!.connection);
        await expect(main.getByTestId('answer-text')).toContainText('Answer through the account server.');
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
        server.setMessagesRefusal('allowance_used');
        await main.getByTestId('go-home').click();
        await showAsk(main);
        await main.getByTestId('ask-input').fill('Where do we claim jobs from the queue?');
        await main.getByTestId('ask-submit').click();
        await expect(main.getByTestId('ask-error')).toContainText(accountSentence('allowance_used', server.resetsAt), {
          timeout: 30_000,
        });
        server.setMessagesRefusal(null);
      });

      await test.step('the typed questions left are said once few are left, read again after each answer and refusal', async () => {
        const note = main.getByTestId('ask-note');
        const input = main.getByTestId('ask-input');
        const ask = async (): Promise<void> => {
          await input.fill('Where do we claim jobs from the queue?');
          await input.press('Enter');
        };
        await expect(note).toHaveCount(0); // none of the month's questions are used
        server.setUsage({ typedQuestions: 7 });
        await ask();
        await expect(note).toContainText('2 typed questions left', { timeout: 30_000 });
        await expect(input).toBeFocused();
        server.setUsage({ typedQuestions: 9 });
        server.setMessagesRefusal('typed_used');
        await ask();
        await expect(main.getByTestId('ask-error')).toContainText(accountSentence('typed_used', server.resetsAt), {
          timeout: 30_000,
        });
        await expect(note).toContainText(dayOf(server.resetsAt));
        await expect(input).toBeFocused();
        server.setMessagesRefusal(null);
        server.setUsage({ typedQuestions: 0 });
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

      await test.step('a paused meeting asks the account for nothing; going on takes a new pass, and a refused one ends it', async () => {
        await main.getByTestId('go-home').click();
        const before = server.to('/listen/token').length;
        const bar = await startMeeting(running, main);
        const goOn = bar.getByRole('button', { name: 'Go on listening' });
        await expect(goOn).toBeVisible({ timeout: 60_000 });
        await main.waitForTimeout(2_000);
        expect(server.to('/listen/token')).toHaveLength(before + 1);
        await goOn.click();
        await expect(bar.getByTestId('meeting-status')).toHaveText('Listening');
        await expect.poll(() => server.to('/listen/token').length).toBe(before + 2);
        await expect(goOn).toBeVisible({ timeout: 60_000 });
        server.setListenRefusal('listening_paused');
        await goOn.click();
        await expectMeetingOver(running, main, { withReason: true });
        expect((await main.evaluate(() => window.howdunnit.meetingStatus())).message).toBe(
          LISTEN_SENTENCES.listening_paused,
        );
        server.setListenRefusal(null);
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

      await test.step('a meeting that a newer one took over ends with that sentence and is reported as done', async () => {
        await main.getByTestId('go-home').click();
        const bar = await startMeeting(running, main);
        const goOn = bar.getByRole('button', { name: 'Go on listening' });
        await expect(goOn).toBeVisible({ timeout: 60_000 });
        server.setListenRefusal('meeting_elsewhere');
        await goOn.click(); // the next pass the old meeting asks for is refused
        await expectMeetingOver(running, main, { withReason: true });
        await expect(main.getByText(LISTEN_SENTENCES.meeting_elsewhere).first()).toBeVisible();
        await expect
          .poll(() =>
            server
              .to('/app/run')
              .map((r) => JSON.parse(r.body) as { kind: string; outcome: string; reason: string | null })
              .filter((r) => r.reason === 'meeting_elsewhere'),
          )
          .toMatchObject([{ kind: 'meeting', outcome: 'done' }]);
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
        // Every model request names its run: its kind, the run's number and the project's.
        const runs = calls.map((r) => r.run ?? '');
        for (const run of runs) expect(run).toMatch(/^(preparation|typed|meeting):[0-9a-f-]{36}:[0-9a-f]{32}$/);
        expect(new Set(runs.map((r) => r.split(':')[2]))).toHaveProperty('size', 1);
        // (The notes of this launch are scripted, so the preparation sends no model request.)
        expect(new Set(runs.map((r) => r.split(':')[0]))).toEqual(new Set(['typed', 'meeting']));
        // The meeting's calls carry the number the listening was opened with.
        const listened = JSON.parse(server.to('/listen/token')[0]!.body) as { meetingId: string };
        expect(runs.filter((r) => r.startsWith('meeting:')).map((r) => r.split(':')[1])).toContain(listened.meetingId);
        // A run is reported once it ends: the preparation, each typed question and the meeting.
        const reported = (): string[] =>
          server.to('/app/run').map((r) => (JSON.parse(r.body) as { kind: string }).kind);
        await expect.poll(() => new Set(reported())).toEqual(new Set(['preparation', 'typed', 'meeting']));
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
            '/app/run',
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
      await expect(main.getByTestId('welcome-own-keys')).toHaveCount(0);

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
        await expect(dialog.getByText(server.email)).toBeVisible(); // the account to buy with
        await expect(dialog.getByRole('button', { name: 'Open the pricing page' })).toBeVisible();
        await expect(dialog.getByText(/\$\d|a month/)).toHaveCount(0); // no plan or price is listed in the app
        expect(server.to('/app/plans')).toHaveLength(0);
        expect(server.to('/v1/messages')).toHaveLength(0); // nothing was sent to a model
        await expect(main.getByTestId('prepare-sheet')).toHaveCount(0);
        //SHOT-PLAN-MONTH
      });

      await test.step('Open the pricing page opens the website in the browser; the step waits, and the payment landing carries the prepare on', async () => {
        const dialog = main.getByRole('dialog', { name: 'Choose a plan' });
        await dialog.getByRole('button', { name: 'Open the pricing page' }).click();
        const waiting = main.getByRole('dialog', { name: 'Waiting for your payment' });
        await expect(waiting).toBeVisible();
        await expect(waiting.getByText('Finish paying in your browser.')).toBeVisible();
        await expect(waiting.getByRole('button', { name: 'Cancel' })).toBeVisible();
        //SHOT-WAITING
        const [, pricing] = await openedPages(running, 2);
        expect(pricing!.origin).toBe(new URL(server.url).origin); // captured: no browser was opened
        expect(pricing!.pathname).toBe('/pricing');
        expect(pricing!.search).toBe('');
        expect(server.to('/app/checkout')).toHaveLength(0);
        // The payment is made on the website; the app notices on its next read.
        server.pay();
        await expect(waiting).toHaveCount(0, { timeout: 30_000 });
        await expect(main.getByTestId('card-status')).toHaveText('Ready', { timeout: 120_000 });
        expect(server.to('/app/account').length).toBeGreaterThan(1); // it kept reading while it waited
      });

      await test.step('Settings shows the plan, when it renews, and Manage account opens the account page on the website', async () => {
        await main.getByTestId('open-settings').click();
        await expect(main.getByTestId('settings-view')).toBeVisible();
        await expect(main.getByTestId('plan-meters').getByRole('heading', { name: 'Pro' })).toBeVisible();
        const renews = { period: 'year' as const, status: 'active' as const, renewsAt: server.renewsAt, endsAt: null };
        await expect(main.getByTestId('plan-billing')).toHaveText(`Renews on ${billingLineOf(renews)!.date}`);
        await expect(main.getByRole('button', { name: 'Choose a plan' })).toHaveCount(0);
        //SHOT-SETTINGS-FUNDED
        await main.getByRole('button', { name: 'Manage account' }).click();
        const pages = await openedPages(running, 3);
        expect(pages[2]!.origin).toBe(new URL(server.url).origin);
        expect(pages[2]!.pathname).toBe('/account');
        expect(server.to('/app/billing')).toHaveLength(0);
      });

      await test.step('Privacy in About opens the privacy page, reached and pressed by keyboard', async () => {
        await main.getByTestId('settings-nav-about').click();
        await main.getByRole('button', { name: 'Privacy', exact: true }).focus();
        await main.keyboard.press('Enter');
        const pages = await openedPages(running, 4);
        expect(pages[3]!.origin).toBe(new URL(server.url).origin);
        expect(pages[3]!.pathname).toBe('/privacy');
        expect(pages[3]!.search).toBe('');
      });
    } finally {
      await Promise.allSettled([server.close(), app?.close()]);
      removeTempDir(base);
    }
  });

  test('Store flavour: Settings offers Choose a plan to a pending account; Cancel leaves; paying on the website shows the plan', async () => {
    test.setTimeout(180_000);
    const server: FakeAccountServer = await startFakeAccountServer('person@example.test', 'pending');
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
        await expect(main.getByRole('button', { name: 'Manage account' })).toHaveCount(0);
        //SHOT-SETTINGS-PENDING
        await main.getByRole('button', { name: 'Choose a plan' }).click();
        await expect(main.getByRole('dialog', { name: 'Choose a plan' })).toBeVisible();
        expect(await openedPages(running, 1)).toHaveLength(1); // only the sign-in page: nothing opens until it is asked
      });

      await test.step('Escape leaves the step and focus returns to Choose a plan', async () => {
        await main.keyboard.press('Escape');
        await expect(main.getByRole('dialog', { name: 'Choose a plan' })).toHaveCount(0);
        await expect(main.getByRole('button', { name: 'Choose a plan' })).toBeFocused();
      });

      await test.step('Cancel while waiting goes back to the step; the payment landing later is shown in Settings', async () => {
        await main.getByRole('button', { name: 'Choose a plan' }).click();
        const dialog = main.getByRole('dialog', { name: 'Choose a plan' });
        await dialog.getByRole('button', { name: 'Open the pricing page' }).click();
        const waiting = main.getByRole('dialog', { name: 'Waiting for your payment' });
        await expect(waiting).toBeVisible();
        await waiting.getByRole('button', { name: 'Cancel' }).click();
        await expect(main.getByRole('dialog', { name: 'Choose a plan' })).toBeVisible();
        await main
          .getByRole('dialog', { name: 'Choose a plan' })
          .getByRole('button', { name: 'Open the pricing page' })
          .click();
        await expect(main.getByRole('dialog', { name: 'Waiting for your payment' })).toBeVisible();
        const pages = await openedPages(running, 3);
        expect(pages.slice(1).map((u) => u.pathname)).toEqual(['/pricing', '/pricing']);
        server.pay('starter', 'month');
        await expect(main.getByRole('dialog')).toHaveCount(0, { timeout: 30_000 });
        await expect(main.getByTestId('plan-meters').getByRole('heading', { name: 'Starter' })).toBeVisible();
        await expect(main.getByRole('button', { name: 'Choose a plan' })).toHaveCount(0);
        await expect(main.getByRole('button', { name: 'Manage account' })).toBeFocused();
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

  test('Store flavour: Sign in points to the browser at once, while a slow one is still opening, and takes it back when none opens', async () => {
    test.setTimeout(120_000);
    const server: FakeAccountServer = await startFakeAccountServer();
    const base = tempDir('howdunnit-account-slow-browser-');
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
      await running.evaluate(() => {
        const g = globalThis as { __howdunnitBrowserOpening?: Promise<void>; __noBrowser?: () => void };
        g.__howdunnitBrowserOpening = new Promise((_, reject) => {
          g.__noBrowser = () => reject(new Error('no browser'));
        });
      });

      await main.getByRole('button', { name: 'Sign in' }).click();
      await openedSignIn(running); // asked for, and still opening
      await expect(main.getByLabel('Paste code')).toBeVisible();

      await running.evaluate(() => (globalThis as { __noBrowser?: () => void }).__noBrowser!());
      await expect(main.getByRole('alert')).toBeVisible();
      await expect(main.getByLabel('Paste code')).toHaveCount(0);
      await expect(main.getByRole('button', { name: 'Sign in' })).toBeVisible();
    } finally {
      await Promise.allSettled([server.close(), app?.close()]);
      await removeTempDir(base);
    }
  });

  test('Store flavour: a sign-in the browser hands back that fails says why, and a new one works', async () => {
    test.setTimeout(180_000);
    const server: FakeAccountServer = await startFakeAccountServer();
    const base = tempDir('howdunnit-account-link-');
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
      /** The hand-back as the system delivers it to a running app: a second launch with the link in its arguments. */
      const handBack = async (code: string, state: string): Promise<void> => {
        const link = `howdunnit://signed-in?code=${code}&state=${state}`;
        await running.evaluate(({ app }, l) => void app.emit('second-instance', {}, ['howdunnit', l]), link);
      };
      const waiting = main.getByText('Finish signing in in your browser.');
      await main.getByTestId('welcome-create').click();
      const [first] = await openedPages(running, 1);
      await expect(waiting).toBeVisible();

      await test.step('a link of no sign-in of ours changes nothing', async () => {
        await handBack('0123456789abcdef0123456789abcdef', 'z'.repeat(22));
        await expect(waiting).toBeVisible();
        expect(server.to('/app/token')).toHaveLength(0);
      });

      await test.step('our link with a code the server refuses ends the wait and says so', async () => {
        await handBack('0123456789abcdef0123456789abcdef', first!.searchParams.get('state')!);
        await expect(main.getByRole('alert')).toContainText('Create account again', { timeout: 10_000 });
        await expect(waiting).toHaveCount(0);
        await expect(main.getByRole('button', { name: 'Create account' })).toBeFocused();
      });

      await test.step('a new sign-in waits without the old failure, and its link signs in', async () => {
        await main.getByRole('button', { name: 'Create account' }).click();
        const second = (await openedPages(running, 2))[1]!;
        await expect(waiting).toBeVisible();
        await expect(main.getByRole('alert')).toHaveCount(0);
        await handBack(server.mintCode(second.searchParams.get('challenge')!), second.searchParams.get('state')!);
        await expect(main.getByTestId('home-empty')).toBeVisible({ timeout: 30_000 });
      });
    } finally {
      await Promise.allSettled([server.close(), app?.close()]);
      removeTempDir(base);
    }
  });

  test('Store flavour: first run with a stopped account offers Sign out only; a paused service lands home', async () => {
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
      await expect(stopped.getByRole('button', { name: 'Sign out' })).toBeFocused();
      await expect(main.getByRole('button', { name: 'Use your own API keys' })).toHaveCount(0);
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
      await main.evaluate(() => window.howdunnit.settingsSet({ setupDone: true }));
      const banner = main.getByTestId('home').getByTestId('account-banner');
      const start = main.getByTestId('start-meeting').first();

      await test.step('sign in through Settings and prepare the project on the account', async () => {
        await main.getByTestId('open-settings').click();
        await main.getByRole('button', { name: 'Sign in' }).click();
        await pasteCodeForPage(running, main, server, 1);
        await expect(main.getByText(server.email)).toBeVisible({ timeout: 30_000 });
        await expect.poll(() => focusedName(main)).toBe('Sign out');
        await main.getByTestId('go-home').click();
        await connectFixture(main, 'build-default');
        await prepareFixture(main);
        await expect(banner).toHaveCount(0);
        await expect(start).toBeEnabled();
      });

      await test.step('a stopped account: one banner with Sign out alone, and the card greyed', async () => {
        server.setAccountStatus('stopped');
        await reopenHome(main);
        await expect(banner).toHaveAttribute('data-block', 'stopped');
        await expect(banner.getByRole('button', { name: 'Sign out' })).toBeVisible();
        await expect(main.getByRole('button', { name: 'Use your own API keys' })).toHaveCount(0);
        await expect(start).toBeDisabled();
        // Settings says the same, with Sign out and no way to own keys: there is no provider list to leave for.
        await main.getByTestId('open-settings').click();
        const answers = main.getByTestId('settings-answers');
        await expect(answers.getByRole('button', { name: 'Sign out' })).toBeVisible();
        await expect(answers.getByRole('button', { name: 'Use your own API keys' })).toHaveCount(0);
        await expect(answers.getByTestId('llm-provider')).toHaveCount(0);
        await expect(answers).not.toContainText('Answers use this account.');
        server.setAccountStatus('active');
        await main.getByTestId('go-home').click();
        await reopenHome(main);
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
        await expect(main.getByRole('button', { name: 'Use your own API keys' })).toHaveCount(0);
        await expect(banner.getByRole('button', { name: 'Sign in' })).toBeVisible();
        await expect(main.getByTestId('open-settings-key')).toHaveCount(0);
        await expect(start).toBeDisabled();
      });
    } finally {
      await Promise.allSettled([server.close(), app?.close()]);
      removeTempDir(base);
    }
  });

  test('Store flavour: the account is the only way to answer, and a page cannot choose an own-key provider', async () => {
    test.setTimeout(120_000);
    const server: FakeAccountServer = await startFakeAccountServer();
    const base = tempDir('howdunnit-account-only-');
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
      await expect(main.getByTestId('welcome-create')).toBeVisible();
      await expect(main.getByTestId('welcome-own-keys')).toHaveCount(0);
      await expect(main.getByRole('button', { name: 'Use your own API keys' })).toHaveCount(0);
      expect((await main.evaluate(() => window.howdunnit.settingsGet())).llm.provider).toBe('howdunnit');
      const providers = await main.evaluate(() => window.howdunnit.providersList());
      const ids = providers.llm.map((p) => p.id);
      expect(ids).toContain('howdunnit');
      for (const own of ['anthropic', 'openai', 'gemini', 'ollama', 'openai-compatible'])
        expect(ids).not.toContain(own);
      // A page that asks for an own-key provider gets the account back.
      const after = await main.evaluate(() =>
        window.howdunnit.settingsSet({ llm: { provider: 'anthropic', model: 'claude-sonnet-5-5' } }),
      );
      expect(after.llm.provider).toBe('howdunnit');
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
