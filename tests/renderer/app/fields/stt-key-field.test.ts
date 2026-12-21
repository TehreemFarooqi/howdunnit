import { beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SttSection } from '../../../../src/renderer/app/fields/SttSection';
import { servicesNamedIn } from '../../../helpers/account-wording';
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

describe('the transcription section by build', () => {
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

  it('the Store build: one note naming the account, and nothing to choose, type or test, whatever provider is stored', () => {
    for (const provider of ['howdunnit', 'anthropic']) {
      const html = render(provider);
      expect(html).toContain('Howdunnit account');
      expect(servicesNamedIn(html)).toEqual([]);
      expect(controls(html)).toEqual({ combobox: false, textbox: false, testButton: false });
      expect(html).not.toContain('<label');
    }
  });

  it('the GitHub build: the provider list, the key field and Test, and no account note', () => {
    h.store = false;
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
});
