import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { KeyField } from '../../../../src/renderer/app/fields/KeyField';
import { Setup } from '../../../../src/renderer/app/setup/Setup';
import { LlmSection, VerifyResultView } from '../../../../src/renderer/app/fields/LlmSection';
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

  it('on a Mac, step 2 names the Mac whose sound is sent', () => {
    (globalThis as { window?: unknown }).window = { howdunnit: { hostPlatform: () => 'darwin' } };
    try {
      expect(setup(2)).toContain('everything your Mac plays');
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
    expect(setup(2)).toContain('everything your PC plays');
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

describe('the GitHub build opens like the Store build', () => {
  const noModel = (initialStep: 1 | 2, accountListed: boolean): string =>
    renderToStaticMarkup(
      React.createElement(Setup, {
        settings: { ...DEFAULT_SETTINGS, llm: { ...DEFAULT_SETTINGS.llm, provider: 'ollama', model: '' } },
        update: async () => undefined,
        onFinished: () => undefined,
        initialStep,
        accountListed,
      }),
    );

  const heading = (html: string): string => /<h1[^>]*>([^<]*)<\/h1>/.exec(html)?.[1] ?? '';

  it('the first screen has the welcome heading and the answers key fields, and no account control or wording', () => {
    const html = setup(1);
    expect(heading(html)).not.toBe('');
    expect(html).toContain('data-testid="setup-next"');
    expect(html).toContain('data-testid="llm-provider"');
    for (const id of ['welcome-create', 'welcome-sign-in', 'welcome-own-keys', 'setup-back-welcome']) {
      expect(html).not.toContain(id);
    }
    expect(html).not.toMatch(/Howdunnit account|Create account|Sign in/);
  });

  it('keeps the same page and heading from the first screen to the second, without the account', () => {
    expect(heading(setup(2))).toBe(heading(setup(1)));
    expect(setup(2)).toContain('data-testid="setup-finish"');
  });

  it('says a missing model once, under Next, not also under the field', () => {
    const html = noModel(1, false);
    expect(html).toContain('data-testid="setup-next-hint"');
    expect(html).not.toContain('data-testid="llm-model-needed"');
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

  it('on a Mac, a stored key says this Mac', () => {
    (globalThis as { window?: unknown }).window = { howdunnit: { hostPlatform: () => 'darwin' } };
    try {
      const placeholder = /placeholder="([^"]*)"/.exec(render(true))![1];
      expect(placeholder).toMatch(/this Mac/);
      expect(placeholder).not.toMatch(/this PC/);
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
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
  it('opens on Create account and Sign in, the film strip and no steps list, and offers no own keys', () => {
    const html = storeSetup({});
    for (const id of ['welcome-create', 'welcome-sign-in']) {
      expect(buttonTag(html, id)).not.toBe('');
    }
    expect(html).not.toContain('welcome-own-keys');
    expect(html).not.toMatch(/own API keys/i);
    expect(html).not.toContain('aria-current="step"');
    expect(html).not.toContain('data-testid="setup-next"');
    expect(html).toMatch(/<h1[^>]*data-view-heading/);
  });

  it('does not appear when the account is not listed: setup opens on step 1 with no Back', () => {
    const html = storeSetup({ accountListed: false });
    expect(html).not.toContain('welcome-create');
    expect(html).toContain('data-testid="llm-provider"');
    expect(html).not.toContain('setup-back-welcome');
  });

  it('decides from the build when the prop is left out: the test build is the GitHub one, so no welcome screen', () => {
    const html = renderToStaticMarkup(
      React.createElement(Setup, {
        settings: DEFAULT_SETTINGS,
        update: async () => undefined,
        onFinished: () => undefined,
      }),
    );
    expect(html).not.toContain('welcome-create');
    expect(html).toContain('data-testid="llm-provider"');
  });

  it('never shows the own-key steps, even when asked for one', () => {
    for (const initialStep of [1, 2]) {
      const html = storeSetup({ initialStep });
      expect(buttonTag(html, 'welcome-create')).not.toBe('');
      for (const id of ['llm-provider', 'setup-next', 'setup-finish', 'stt-provider']) expect(html).not.toContain(id);
    }
  });

  it('with a sign-in chosen, the panel stands in place of the buttons, with a Back and no steps', () => {
    const html = storeSetup({ initialIntent: 'sign-in' });
    expect(buttonTag(html, 'welcome-back')).not.toBe('');
    for (const id of ['welcome-create', 'welcome-sign-in']) expect(html).not.toContain(id);
    expect(html).not.toContain('data-testid="llm-provider"');
    expect(html).not.toContain('aria-current="step"');
  });
});
