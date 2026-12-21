import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AnswersSection } from '../../../../src/renderer/app/settings/sections/AnswersSection';
import { DEFAULT_SETTINGS } from '../../../../src/shared/constants';

const h = vi.hoisted(() => ({ store: true }));
vi.mock('../../../../src/shared/flavour', () => ({
  get FLAVOUR() {
    return h.store ? 'store' : 'github';
  },
  accountAvailable: () => h.store,
}));

const render = (provider: string): string =>
  renderToStaticMarkup(
    React.createElement(AnswersSection, {
      settings: { ...DEFAULT_SETTINGS, llm: { ...DEFAULT_SETTINGS.llm, provider } },
      update: async () => undefined,
    }),
  );

beforeEach(() => {
  h.store = true;
});

describe('Settings, Answers', () => {
  it('the Store build shows the account and no provider list, key field, model field or way to own keys', () => {
    for (const provider of ['howdunnit', 'anthropic']) {
      const html = render(provider);
      expect(html).toContain('Howdunnit account');
      for (const absent of ['llm-provider', 'llm-model', 'llm-test', 'key-input', 'own API keys']) {
        expect(html).not.toContain(absent);
      }
    }
  });

  it('the GitHub build lists the providers and their key fields', () => {
    h.store = false;
    const html = render('anthropic');
    expect(html).toContain('data-testid="llm-provider"');
    expect(html).toContain('data-testid="llm-model"');
  });
});
