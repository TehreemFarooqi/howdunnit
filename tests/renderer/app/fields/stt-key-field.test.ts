import { beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SttSection } from '../../../../src/renderer/app/fields/SttSection';
import { Setup } from '../../../../src/renderer/app/setup/Setup';
import { servicesNamedIn } from '../../../helpers/account-wording';
import { DEEPGRAM } from '../../../../src/shared/stt-providers';
import { DEFAULT_SETTINGS } from '../../../../src/shared/constants';
import { sttNeedsKeyField } from '../../../../src/renderer/app/fields/stt-key-field';

const h = vi.hoisted(() => ({ store: true }));
vi.mock('../../../../src/shared/flavour', () => ({
  get FLAVOUR() {
    return h.store ? 'store' : 'github';
  },
  accountAvailable: () => h.store,
}));

describe('sttNeedsKeyField', () => {
  it('is true for a shipped provider that needs a key, from the shared spec and so on the first render', () => {
    expect(sttNeedsKeyField('deepgram')).toBe(true);
  });
  it('is false for an id with no spec, such as the fake provider of the end-to-end run', () => {
    expect(sttNeedsKeyField('fake')).toBe(false);
    expect(sttNeedsKeyField('')).toBe(false);
  });
});

describe('the transcription section with the account', () => {
  const settingsFor = (llmProvider: string): typeof DEFAULT_SETTINGS => ({
    ...DEFAULT_SETTINGS,
    llm: { ...DEFAULT_SETTINGS.llm, provider: llmProvider },
  });
  const render = (llmProvider: string): string =>
    renderToStaticMarkup(
      React.createElement(SttSection, { settings: settingsFor(llmProvider), update: async () => undefined }),
    );
  // Controls by element: a provider list (combobox), a key field (textbox) and the Test button.
  const controls = (html: string): { combobox: boolean; textbox: boolean; testButton: boolean } => ({
    combobox: /<select\b/.test(html),
    textbox: /<input\b/.test(html),
    testButton: />Test connection<\/button>/.test(html),
  });
  beforeEach(() => {
    h.store = true;
  });

  it('answers on the account: one note naming the account, and nothing to choose, type or test', () => {
    const html = render('howdunnit');
    expect(html).toContain('Howdunnit account');
    expect(servicesNamedIn(html)).toEqual([]);
    expect(controls(html)).toEqual({ combobox: false, textbox: false, testButton: false });
    expect(html).not.toContain('<label');
  });

  it('own keys: the provider list, the key field and Test, and no account note', () => {
    const html = render('anthropic');
    expect(html).not.toContain('Howdunnit account');
    expect(controls(html)).toEqual({ combobox: true, textbox: true, testButton: true });
    expect(html).toContain('>Provider</label>');
  });

  it('the GitHub build, even with a saved account provider: the own-key fields', () => {
    h.store = false;
    const html = render('howdunnit');
    expect(controls(html)).toEqual({ combobox: true, textbox: true, testButton: true });
  });

  it('first-run setup with the account does not show the transcription key section', () => {
    const html = renderToStaticMarkup(
      React.createElement(Setup, {
        settings: settingsFor('howdunnit'),
        update: async () => undefined,
        onFinished: () => undefined,
        initialStep: 2,
        accountListed: true,
      }),
    );
    expect(controls(html).combobox).toBe(false);
    expect(controls(html).textbox).toBe(false);
    expect(controls(html).testButton).toBe(false);
  });

  it('first-run setup says where heard audio and turns go: the account with it, the speech service and the provider with own keys', () => {
    const step2 = (p: string): string =>
      renderToStaticMarkup(
        React.createElement(Setup, {
          settings: settingsFor(p),
          update: async () => undefined,
          onFinished: () => undefined,
          initialStep: 2,
          accountListed: true,
        }),
      );
    const account = step2('howdunnit');
    expect(account).toContain('Howdunnit account');
    expect(servicesNamedIn(account)).toEqual([]);
    const own = step2('anthropic');
    expect(own).toContain(DEEPGRAM.name);
    expect(own).not.toContain('Howdunnit account');
  });
});
