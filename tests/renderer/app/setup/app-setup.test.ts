import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SetupAccountStatus } from '../../../../src/renderer/app/settings/account-flow';
import { KeyField } from '../../../../src/renderer/app/fields/KeyField';
import { Setup, setupViaAccount } from '../../../../src/renderer/app/setup/Setup';
import { LlmSection, listedProviders, VerifyResultView } from '../../../../src/renderer/app/fields/LlmSection';
import { SttSection } from '../../../../src/renderer/app/fields/SttSection';
import {
  canAdvance,
  canSkip,
  finishHint,
  nextHint,
  previousStep,
} from '../../../../src/renderer/app/setup/setup-steps';
import { DEFAULT_SETTINGS } from '../../../../src/shared/constants';

const setup = (initialStep: 1 | 2, saveError: string | null = null): string =>
  renderToStaticMarkup(
    React.createElement(Setup, {
      settings: DEFAULT_SETTINGS,
      update: async () => undefined,
      onFinished: () => undefined,
      initialStep,
      accountListed: false,
      saveError,
    }),
  );

const buttonTag = (html: string, id: string): string =>
  new RegExp(`<button[^>]*data-testid="${id}"[^>]*>`).exec(html)?.[0] ?? '';

const heading = (html: string): string => /<h1[^>]*>(.*?)<\/h1>/.exec(html)?.[1] ?? '';
const lead = (html: string): string => /<p class="lead[^>]*>(.*?)<\/p>/.exec(html)?.[1] ?? '';
const withProvider = (provider: string, initialStep: 1 | 2): string =>
  renderToStaticMarkup(
    React.createElement(Setup, {
      settings: { ...DEFAULT_SETTINGS, llm: { ...DEFAULT_SETTINGS.llm, provider } },
      update: async () => undefined,
      onFinished: () => undefined,
      initialStep,
      accountListed: false,
    }),
  );

describe('first-run heading and lead with the account', () => {
  it('follows the account while it is shown in step 1 or is the stored provider', () => {
    expect(setupViaAccount(null, 'anthropic')).toBe(false);
    expect(setupViaAccount({ status: 'signed-out' }, 'anthropic')).toBe(true);
    expect(setupViaAccount(null, 'howdunnit')).toBe(true);
  });
  it('changes the heading and the lead when the account is the stored provider, in both steps', () => {
    for (const step of [1, 2] as const) {
      const own = withProvider('anthropic', step);
      const account = withProvider('howdunnit', step);
      expect(heading(account)).not.toBe('');
      expect(heading(account)).not.toBe(heading(own));
      expect(lead(account)).not.toBe(lead(own));
    }
  });
  it('names where heard turns go differently in step 2 once the account is the stored provider', () => {
    const para = (html: string): string =>
      /Nothing heard is saved/.test(html)
        ? (/<p class="body-s hd-muted">(In a meeting[\s\S]*?)<\/p>/.exec(html)?.[1] ?? '')
        : '';
    expect(para(withProvider('howdunnit', 2))).not.toBe('');
    expect(para(withProvider('howdunnit', 2))).not.toBe(para(withProvider('anthropic', 2)));
  });
  it('leaves the heading and the lead as they are for every other provider', () => {
    expect(heading(withProvider('openai', 1))).toBe(heading(setup(1)));
    expect(lead(withProvider('openai', 1))).toBe(lead(setup(1)));
  });
});

describe('setup steps', () => {
  it('step 1 advances only after a good test and a stored, non-empty model', () => {
    expect(canAdvance(1, { verifyOk: false, modelStored: false })).toBe(false);
    expect(canAdvance(1, { verifyOk: false, modelStored: true })).toBe(false);
    expect(canAdvance(1, { verifyOk: true, modelStored: false })).toBe(false);
    expect(canAdvance(1, { verifyOk: true, modelStored: true })).toBe(true);
  });

  it('step 2 finishes with Finish only after a good test of the transcription key; an untested key does not enable it', () => {
    expect(canAdvance(2, { verifyOk: false, modelStored: true })).toBe(false);
    expect(canAdvance(2, { verifyOk: true, modelStored: true })).toBe(true);
  });

  it('Skip for now is always available on step 2 and never on step 1', () => {
    expect(canSkip(2)).toBe(true);
    expect(canSkip(1)).toBe(false);
  });
});

describe('the setup screen', () => {
  it('step 1 shows both numbered steps, marks the current one, and offers Next but not Finish', () => {
    const html = setup(1);
    expect(html).toContain('data-testid="setup"');
    expect(html.match(/aria-current="step"/g)).toHaveLength(1);
    expect(html).toContain('data-testid="setup-next"');
    expect(html).not.toContain('data-testid="setup-finish"');
  });

  it('step 2 offers Finish and Back but not Next', () => {
    const html = setup(2);
    expect(html).toContain('data-testid="setup-finish"');
    expect(html).toContain('data-testid="setup-back"');
    expect(html).not.toContain('data-testid="setup-next"');
  });

  it('step 2 has an enabled Skip for now beside Finish; step 1 has none', () => {
    const two = setup(2);
    expect(two).toMatch(/<button[^>]*data-testid="setup-skip"[^>]*>Skip for now<\/button>/);
    expect(buttonTag(two, 'setup-skip')).not.toMatch(/disabled/);
    expect(setup(1)).not.toContain('setup-skip');
  });

  it('Finish waits for a good test and says why, in a hint it is described by', () => {
    const html = setup(2);
    expect(buttonTag(html, 'setup-finish')).toMatch(/disabled/);
    expect(buttonTag(html, 'setup-finish')).toContain('aria-describedby="setup-finish-hint"');
    const hint = finishHint({ verifyOk: false, modelStored: true });
    expect(hint).toBeTruthy();
    expect(html).toContain(`id="setup-finish-hint"`);
    expect(new RegExp(`id="setup-finish-hint"[^>]*>${hint}`).test(html)).toBe(true);
    expect(finishHint({ verifyOk: true, modelStored: true })).toBeNull();
  });

  it('Next waits for a good test and a model, says why, and the hint goes away when it is enabled', () => {
    const html = setup(1);
    expect(buttonTag(html, 'setup-next')).toMatch(/disabled/);
    expect(buttonTag(html, 'setup-next')).toContain('aria-describedby="setup-next-hint"');
    expect(html).toContain('data-testid="setup-next-hint"');
    const hint = nextHint({ verifyOk: false, modelStored: true });
    expect(hint).toBeTruthy();
    expect(new RegExp(`id="setup-next-hint"[^>]*>${hint}`).test(html)).toBe(true);
    // A good test with no model is a different reason from an untested connection.
    expect(nextHint({ verifyOk: true, modelStored: false })).toBeTruthy();
    expect(nextHint({ verifyOk: true, modelStored: false })).not.toBe(hint);
    expect(nextHint({ verifyOk: true, modelStored: true })).toBeNull();
  });

  it('a model typed and then cleared leaves Next disabled: only the stored model counts', () => {
    // The screen reads the stored model, so clearing it (settings.llm.model back to empty) disables Next even after a good test.
    expect(canAdvance(1, { verifyOk: true, modelStored: ''.trim() !== '' })).toBe(false);
    const html = renderToStaticMarkup(
      React.createElement(Setup, {
        settings: { ...DEFAULT_SETTINGS, llm: { ...DEFAULT_SETTINGS.llm, provider: 'ollama', model: '' } },
        update: async () => undefined,
        onFinished: () => undefined,
        initialStep: 1,
        accountListed: false,
      }),
    );
    expect(buttonTag(html, 'setup-next')).toMatch(/disabled/);
  });

  it('Back returns from step 2 to step 1, and step 1 has none', () => {
    expect(setup(2)).toContain('data-testid="setup-back"');
    expect(setup(1)).not.toContain('setup-back');
    expect(previousStep(2)).toBe(1);
    expect(previousStep(1)).toBe(1);
  });

  it('shows the save error as an alert, and nothing when there is none', () => {
    const withError = setup(1, 'Setting not saved: nope');
    expect(withError).toMatch(/role="alert"[^>]*>Setting not saved: nope/);
    expect(withError).toContain('data-testid="setup-save-error"');
    expect(setup(1)).not.toContain('setup-save-error');
    expect(setup(2, 'Setting not saved: nope')).toContain('setup-save-error');
  });
});

describe('KeyField', () => {
  const render = (hasKey: boolean): string =>
    renderToStaticMarkup(React.createElement(KeyField, { providerId: 'anthropic', hasKey, onSaved: () => undefined }));
  const saveLabel = (html: string): string => /data-testid="key-save-anthropic"[^>]*>([^<]*)</.exec(html)![1];

  it('is a password field with a label, and never shows a stored key', () => {
    const html = render(true);
    expect(html).toContain('data-testid="key-input-anthropic"');
    expect(html).toMatch(/<input[^>]*type="password"/);
    expect(html).toMatch(/<label[^>]*>[\s\S]*API key[\s\S]*<\/label>/);
    expect(html).not.toMatch(/<input[^>]*\svalue="[^"]+"/);
  });

  it('tells a stored key from none: the placeholder and the button differ', () => {
    const none = render(false);
    const stored = render(true);
    expect(/placeholder="([^"]*)"/.exec(none)![1]).not.toBe(/placeholder="([^"]*)"/.exec(stored)![1]);
    expect(saveLabel(none)).not.toBe(saveLabel(stored));
  });

  it('keeps an empty status region for the success line, so the line is announced when it appears', () => {
    expect(render(true)).toMatch(/<span role="status"><\/span>/);
    expect(render(false)).toMatch(/<span role="status"><\/span>/);
  });
});

describe('setup fixes', () => {
  const noop = (): undefined => undefined;

  it('a provider switch remounts the key field (the key follows the provider id)', () => {
    const a = React.createElement(KeyField, {
      key: 'anthropic',
      providerId: 'anthropic',
      hasKey: false,
      onSaved: noop,
    });
    const b = React.createElement(KeyField, { key: 'openai', providerId: 'openai', hasKey: false, onSaved: noop });
    expect(a.key).not.toBe(b.key);
  });

  it('every label points at exactly one control and every control has a label', () => {
    const htmls = [
      setup(1),
      setup(2),
      renderToStaticMarkup(React.createElement(KeyField, { providerId: 'anthropic', hasKey: false, onSaved: noop })),
      renderToStaticMarkup(
        React.createElement(LlmSection, { settings: DEFAULT_SETTINGS, update: async () => undefined }),
      ),
      renderToStaticMarkup(
        React.createElement(SttSection, { settings: DEFAULT_SETTINGS, update: async () => undefined }),
      ),
    ];
    for (const html of htmls) {
      const fors = [...html.matchAll(/<label[^>]*\sfor="([^"]+)"/g)].map((m) => m[1]);
      for (const f of fors) expect(html.match(new RegExp(`<(?:input|select)[^>]*\\sid="${f}"`, 'g'))).toHaveLength(1);
      const controls = [...html.matchAll(/<(?:input|select)\b[^>]*>/g)].map((m) => m[0]);
      for (const c of controls) {
        const id = /\sid="([^"]+)"/.exec(c)?.[1];
        expect(id && fors.includes(id)).toBeTruthy();
      }
      expect(html).not.toMatch(/<label(?![^>]*\sfor=)/);
    }
    expect(htmls[3]).toContain('<label');
    expect(htmls[4]).toContain('<label');
  });

  it('the test result sits in a live region that exists before any result', () => {
    const empty = renderToStaticMarkup(React.createElement(VerifyResultView, { result: null }));
    expect(empty).toContain('role="status"');
    expect(empty).toContain('aria-live="polite"');
    expect(empty).not.toContain('verify-result');
    const ok = renderToStaticMarkup(React.createElement(VerifyResultView, { result: { ok: true, message: '' } }));
    expect(ok).toContain('data-testid="verify-result"');
    expect(ok.indexOf('role="status"')).toBeLessThan(ok.indexOf('verify-result'));
    for (const html of [setup(1), setup(2)]) expect(html).toContain('role="status"');
  });
});

const storeSetup = (over: Record<string, unknown>): string =>
  renderToStaticMarkup(
    React.createElement(Setup, {
      settings: DEFAULT_SETTINGS,
      update: async () => undefined,
      onFinished: () => undefined,
      accountListed: true,
      ...over,
    } as React.ComponentProps<typeof Setup>),
  );

describe('the welcome screen (Store build)', () => {
  it('opens on three choices and no steps list', () => {
    const html = storeSetup({});
    for (const id of ['welcome-create', 'welcome-sign-in', 'welcome-own-keys']) {
      expect(buttonTag(html, id)).not.toBe('');
    }
    expect(html).not.toContain('app-steps');
    expect(html).not.toContain('data-testid="setup-next"');
    expect(html).toMatch(/<h1[^>]*data-view-heading/);
  });

  it('does not appear when the account is not listed: setup opens on step 1 with no Back', () => {
    const html = storeSetup({ accountListed: false });
    expect(html).not.toContain('welcome-create');
    expect(html).toContain('data-testid="llm-provider"');
    expect(html).not.toContain('setup-back-welcome');
  });

  it('own-keys step 1 has no account in the provider list and a Back to the welcome screen', () => {
    const html = storeSetup({ initialStep: 1, initialMode: 'keys' });
    expect(html).toContain('data-testid="llm-provider"');
    expect(html).not.toContain('value="howdunnit"');
    expect(html).toContain('data-testid="setup-back-welcome"');
  });

  it('keys mode step 1 reads as own keys even while the stored provider is still the account', () => {
    const html = storeSetup({
      initialStep: 1,
      initialMode: 'keys',
      settings: { ...DEFAULT_SETTINGS, llm: { ...DEFAULT_SETTINGS.llm, provider: 'howdunnit' } },
    });
    expect(heading(html)).toBe(heading(storeSetup({ initialStep: 1, initialMode: 'keys' })));
  });

  it('account step 1 has no provider select, offers own keys instead and Back, and waits on the account', () => {
    const html = storeSetup({ initialStep: 1, initialMode: 'account' });
    expect(html).not.toContain('data-testid="llm-provider"');
    expect(html).toContain('data-testid="setup-own-keys"');
    expect(html).toContain('data-testid="setup-back-welcome"');
    expect(buttonTag(html, 'setup-next')).toMatch(/disabled/);
    expect(html).toContain('id="setup-next-hint"');
  });
});

describe('the own-keys provider list', () => {
  const list = [
    { id: 'anthropic', displayName: 'Anthropic', needsApiKey: true },
    { id: 'howdunnit', displayName: 'Howdunnit account', needsApiKey: false },
  ] as unknown as Parameters<typeof listedProviders>[0];
  it('leaves the account out when hidden and keeps it otherwise', () => {
    expect(listedProviders(list, true).map((p) => p.id)).toEqual(['anthropic']);
    expect(listedProviders(list, false).map((p) => p.id)).toEqual(['anthropic', 'howdunnit']);
    expect(listedProviders(list, undefined)).toHaveLength(2);
  });
});

describe('setup step 1 with the Howdunnit account', () => {
  const base = { verifyOk: false, modelStored: false };
  const acct = (status: SetupAccountStatus, inUse: boolean) => ({
    ...base,
    account: { status, inUse },
  });

  it('advances only when the account is active and answers use it, whatever the test and model say', () => {
    expect(canAdvance(1, acct('signed-out', false))).toBe(false);
    expect(canAdvance(1, acct('pending', false))).toBe(false);
    expect(canAdvance(1, acct('stopped', false))).toBe(false);
    expect(canAdvance(1, acct('unavailable', true))).toBe(false);
    expect(canAdvance(1, acct('unreadable', true))).toBe(false);
    expect(canAdvance(1, acct('active', false))).toBe(false);
    expect(canAdvance(1, acct('active', true))).toBe(true);
    expect(canAdvance(1, acct('pending', true))).toBe(false);
    expect(canAdvance(1, { verifyOk: true, modelStored: true, account: { status: 'active', inUse: false } })).toBe(
      false,
    );
  });

  it('keeps step 2 as it was', () => {
    expect(canAdvance(2, acct('active', true))).toBe(false);
  });

  it('gives a hint for each state, none once it advances, and never asks for a test', () => {
    const hints = [
      nextHint(acct('signed-out', false)),
      nextHint(acct('pending', false)),
      nextHint(acct('stopped', false)),
      nextHint(acct('active', false)),
      nextHint(acct('unavailable', false)),
      nextHint(acct('unreadable', false)),
    ];
    for (const h of hints) expect(h).toBeTruthy();
    expect(new Set(hints).size).toBe(6);
    for (const h of hints) expect(h).not.toMatch(/test/i);
    expect(nextHint(acct('active', true))).toBeNull();
  });
});
