// Keyboard focus, measured in the running main window in both themes: tab through the screens and, for every control that takes focus,
// read what the browser actually draws (outline and ring shadows) and the ground behind it, and require a visible indicator with at
// least 3 to 1 contrast against that ground (WCAG 1.4.11). It replaces the tests that read base.css for the focus colour and its edge.
import { expect, test, type Page } from '@playwright/test';
import { over, parseColour, ratio, type Colour } from '../helpers/contrast';
import { bootMeetingApp, built, showAsk, showProject } from './helpers';

interface Focused {
  label: string;
  classes: string;
  /** The element, then each ancestor that holds the focus within it, as computed styles. */
  marks: Array<{
    outlineStyle: string;
    outlineWidth: string;
    outlineColor: string;
    boxShadow: string;
    bg: string[];
    parentBg: string[];
  }>;
}

/** What the focused element and its focus-within ancestors draw, plus the backgrounds behind them (own, then up the tree). */
async function readFocused(): Promise<Focused | null> {
  // A fade between two states is not the state: wait for the transitions that are running.
  await Promise.all(
    document
      .getAnimations()
      .filter((a) => a instanceof CSSTransition)
      .map((a) => a.finished.catch(() => undefined)),
  );
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  const bgChain = (from: Element | null): string[] => {
    const out: string[] = [];
    for (let n = from; n; n = n.parentElement) out.push(getComputedStyle(n).backgroundColor);
    return out;
  };
  const marks: Focused['marks'] = [];
  for (let n: Element | null = el; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
    if (n !== el && !n.matches(':focus-within')) continue;
    const s = getComputedStyle(n);
    marks.push({
      outlineStyle: s.outlineStyle,
      outlineWidth: s.outlineWidth,
      outlineColor: s.outlineColor,
      boxShadow: s.boxShadow,
      bg: bgChain(n),
      parentBg: bgChain(n.parentElement),
    });
  }
  const id = el.getAttribute('data-testid') ?? '';
  return {
    label: `${el.tagName.toLowerCase()}${id ? `[${id}]` : ''} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30)}"`,
    classes: el.className?.toString() ?? '',
    marks,
  };
}

/** The ground the chain of backgrounds adds up to: layers laid over each other until one is opaque. */
function ground(chain: string[]): Colour {
  let acc: Colour | null = null;
  for (const css of chain) {
    const c = parseColour(css);
    if (!c || c.alpha === 0) continue;
    acc = acc ? over(acc, c) : c;
    if (acc.alpha >= 0.999) return acc;
  }
  throw new Error(`no opaque ground in ${chain.join(' | ')}`);
}

/** The colours of the focus indicator one element draws: its outline (when it is a real line) and any ring shadow (no offset, no blur, 2px or more). */
function indicators(mark: Focused['marks'][number]): Array<{ colour: Colour; inset: boolean; what: string }> {
  const found: Array<{ colour: Colour; inset: boolean; what: string }> = [];
  const outline = parseColour(mark.outlineColor);
  if (mark.outlineStyle !== 'none' && parseFloat(mark.outlineWidth) >= 2 && outline && outline.alpha > 0)
    found.push({ colour: outline, inset: false, what: `outline ${mark.outlineWidth}` });
  if (mark.boxShadow !== 'none') {
    for (const part of mark.boxShadow.split(/,\s*(?=(?:rgba?|color)\()/)) {
      const m = /^((?:rgba?|color)\([^)]*\))\s+(.*)$/.exec(part.trim());
      if (!m) continue;
      const nums = [...m[2]!.matchAll(/(-?[\d.]+)px/g)].map((x) => Number(x[1]));
      const colour = parseColour(m[1]!);
      if (
        colour &&
        colour.alpha > 0 &&
        nums.length === 4 &&
        nums[0] === 0 &&
        nums[1] === 0 &&
        nums[2] === 0 &&
        nums[3]! >= 2
      )
        found.push({
          colour,
          inset: /\binset\b/.test(m[2]!),
          what: `ring ${nums[3]}px${/\binset\b/.test(m[2]!) ? ' inset' : ''}`,
        });
    }
  }
  return found;
}

/** Dark is the page's own theme: it carries no data-theme attribute. */
async function expectTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.getAttribute('data-theme') ?? 'dark'))
    .toBe(theme);
}

/** Tabs through the page and returns what each distinct control that took focus draws. */
async function tabThrough(page: Page, max: number): Promise<Focused[]> {
  const seen = new Map<string, Focused>();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    const f = await page.evaluate(readFocused);
    if (!f) continue;
    if (seen.has(f.label) && i > 0 && [...seen.keys()][0] === f.label) break; // back at the first control
    seen.set(f.label, f);
  }
  return [...seen.values()];
}

test.describe('keyboard focus is visible in both themes', () => {
  test.skip(!built && !process.env.CI, 'run `npm run build` first');

  for (const theme of ['dark', 'light'] as const) {
    test(`${theme} theme: every control reached by Tab shows a focus ring with 3 to 1 contrast`, async () => {
      test.setTimeout(180_000);
      const { app, main, cleanup } = await bootMeetingApp('silent', 'howdunnit-e2e-focus-');
      try {
        await main.evaluate((t) => window.howdunnit.settingsSet({ appearance: { theme: t } }), theme);
        await expectTheme(main, theme);

        const all: Focused[] = [];
        await showProject(main);
        all.push(...(await tabThrough(main, 40)));
        await showAsk(main);
        await expect(main.getByTestId('ask-input')).toBeVisible();
        all.push(...(await tabThrough(main, 40)));
        await main.getByTestId('open-settings').click();
        await expect(main.getByTestId('settings-view')).toBeVisible();
        const settingsFirst = all.length;
        const sections = main.locator('[data-testid^="settings-nav-"]');
        const count = await sections.count();
        expect(count, 'settings sections').toBeGreaterThan(3);
        for (let i = 0; i < count; i++) {
          await sections.nth(i).click();
          all.push(...(await tabThrough(main, 60)));
        }
        expect(all.length - settingsFirst, 'settings controls reached').toBeGreaterThan(8);

        // Each kind of control the design system draws has been reached at least once.
        for (const kind of ['hd-btn', 'hd-field', 'hd-switch', 'hd-iconbtn']) {
          expect(
            all.some((f) => f.classes.split(/\s+/).includes(kind)),
            `a ${kind} was reached`,
          ).toBe(true);
        }

        const bad: string[] = [];
        for (const f of all) {
          const verdicts = f.marks.flatMap((mark) =>
            indicators(mark).map((ind) => {
              const behind = ground(ind.inset ? mark.bg : mark.parentBg);
              return { what: ind.what, ratio: ratio(ind.colour.rgb, behind.rgb) };
            }),
          );
          if (!verdicts.some((v) => v.ratio >= 3))
            bad.push(
              `${f.label}: ${verdicts.length === 0 ? 'draws no focus indicator' : verdicts.map((v) => `${v.what} ${v.ratio.toFixed(2)}:1`).join(', ')}`,
            );
        }
        expect(bad, 'controls whose focus cannot be seen').toEqual([]);
      } finally {
        await app.close();
        cleanup();
      }
    });
  }

  test('a button that goes grey or goes away leaves the keyboard somewhere useful', async () => {
    test.setTimeout(120_000);
    // The fake model holds each answer open after its first piece, so it can be cancelled.
    const { app, main, cleanup } = await bootMeetingApp('silent', 'howdunnit-e2e-focus-kept-', {
      HOWDUNNIT_E2E_ANSWER_GATE: '1',
    });
    try {
      await showProject(main);
      const card = main.getByTestId('project-card');
      // Pressed with the keyboard, the button is greyed out while it works: the card's heading takes the focus.
      const catchUp = card.getByRole('button', { name: 'Catch up on changes' });
      await catchUp.focus();
      await main.keyboard.press('Enter');
      await expect(card.getByRole('heading')).toBeFocused();

      await showAsk(main);
      const input = main.getByTestId('ask-input');
      await input.fill('Where do we claim jobs from the queue?');
      await input.press('Enter');
      const cancel = main.getByRole('button', { name: 'Cancel answer' });
      await cancel.focus();
      await main.keyboard.press('Enter');
      await expect(cancel).toHaveCount(0);
      await expect(input).toBeFocused();

      // An answer that ends by itself takes Cancel with it: the field gets the focus then too.
      await input.press('Enter');
      await cancel.focus();
      await app.evaluate(() =>
        (globalThis as unknown as { __howdunnitE2E: { releaseAll(): void } }).__howdunnitE2E.releaseAll(),
      );
      await expect(cancel).toHaveCount(0);
      await expect(input).toBeFocused();
    } finally {
      await app.close();
      cleanup();
    }
  });

  test('a control that shows its own state with a shadow keeps it while it has focus', async () => {
    test.setTimeout(120_000);
    const { app, main, cleanup } = await bootMeetingApp('silent', 'howdunnit-e2e-focus-own-');
    try {
      for (const theme of ['dark', 'light'] as const) {
        await main.evaluate((t) => window.howdunnit.settingsSet({ appearance: { theme: t } }), theme);
        await expectTheme(main, theme);
        await main.getByTestId('open-settings').click();
        await expect(main.getByTestId('settings-view')).toBeVisible();
        await main.getByTestId('settings-nav-appearance').click();
        const chosen = main.getByTestId(`theme-${theme}`);
        await expect(chosen).toHaveAttribute('aria-pressed', 'true');
        await main.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        const resting = await chosen.evaluate((el) => getComputedStyle(el).boxShadow);
        await chosen.focus();
        await main.keyboard.press('Shift+Tab'); // move away and back by keyboard so :focus-visible applies
        await main.keyboard.press('Tab');
        await expect(chosen).toBeFocused();
        const focused = await chosen.evaluate((el) => getComputedStyle(el).boxShadow);
        expect(resting, `${theme}: the chosen theme draws a mark of its own`).not.toBe('none');
        expect(focused, `${theme}: the chosen theme's own mark survives focus`).toContain(resting);
        await main.getByTestId('go-home').click();
      }
    } finally {
      await app.close();
      cleanup();
    }
  });
});
