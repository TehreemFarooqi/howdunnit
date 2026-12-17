import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { KeySaveError, saveKeyCall } from '../../../../src/renderer/app/fields/KeyField';
import { keyFieldsShown, LlmSection, providerInUseNote } from '../../../../src/renderer/app/fields/LlmSection';
import {
  modelHint,
  PROVIDER_CHANGE_NOTICE,
  providerChangePatch,
  providerNoticeShown,
  providerSelectHandler,
  ProviderNotice,
} from '../../../../src/renderer/app/fields/provider-change';
import { FALLBACK_ERROR } from '../../../../src/renderer/common/format';
import { DEFAULT_SETTINGS } from '../../../../src/shared/constants';
import { settingsPatchSchema } from '../../../../src/shared/settings-schema';
import { DEFAULT_ANSWER_MODELS } from '../../../../src/shared/models';

describe('changing the provider chooses the model', () => {
  it('gives a provider with a default its own default model', () => {
    expect(providerChangePatch('anthropic')).toEqual({
      llm: { provider: 'anthropic', model: DEFAULT_ANSWER_MODELS.anthropic },
    });
    expect(providerChangePatch('openai')).toEqual({ llm: { provider: 'openai', model: DEFAULT_ANSWER_MODELS.openai } });
    expect(providerChangePatch('gemini').llm?.model).toBe(DEFAULT_ANSWER_MODELS.gemini);
  });
  it('gives a provider with no default an empty model, so a name is never carried over', () => {
    expect(providerChangePatch('ollama')).toEqual({ llm: { provider: 'ollama', model: '' } });
    expect(providerChangePatch('openai-compatible')).toEqual({ llm: { provider: 'openai-compatible', model: '' } });
  });
  it('goes from Anthropic to Ollama and back without keeping a name from the other side', () => {
    const toOllama = providerChangePatch('ollama');
    expect(toOllama.llm?.model).toBe('');
    expect(providerChangePatch('anthropic').llm?.model).toBe(DEFAULT_ANSWER_MODELS.anthropic);
  });
  it('is one patch the existing settings path accepts, and it changes nothing about the address', () => {
    for (const id of ['anthropic', 'ollama', 'openai-compatible']) {
      const patch = providerChangePatch(id);
      expect(settingsPatchSchema.safeParse(patch).success, id).toBe(true);
      expect(Object.keys(patch)).toEqual(['llm']);
      expect(Object.keys(patch.llm ?? {}).sort()).toEqual(['model', 'provider']);
    }
  });
  it('asks for a model while the model is empty, and not otherwise', () => {
    expect(modelHint('')).toBeTruthy();
    expect(modelHint('  ')).toBe(modelHint(''));
    expect(modelHint('llama3')).toBeNull();
  });
  it('the provider select handler saves the whole patch for the chosen provider, once per change', () => {
    const saved: unknown[] = [];
    const handler = providerSelectHandler((p) => saved.push(p));
    handler({ target: { value: 'ollama' } });
    handler({ target: { value: 'openai' } });
    expect(saved).toEqual([
      { llm: { provider: 'ollama', model: '' } },
      { llm: { provider: 'openai', model: DEFAULT_ANSWER_MODELS.openai } },
    ]);
  });
});

describe('the provider fields', () => {
  const render = (provider: string, model = ''): string =>
    renderToStaticMarkup(
      React.createElement(LlmSection, {
        settings: { ...DEFAULT_SETTINGS, llm: { ...DEFAULT_SETTINGS.llm, provider, model } },
        update: async () => undefined,
      }),
    );
  // The provider list loads in an effect, so the static markup has the fields that do not depend on it.
  it('shows the model-needed line when the model is empty', () => {
    expect(render('ollama', '')).toContain('data-testid="llm-model-needed"');
    expect(render('ollama', 'llama3')).not.toContain('llm-model-needed');
  });
});

describe('the key and address fields follow the provider shown in the list', () => {
  it('are hidden while the account is shown, even when a keyed provider is the stored one', () => {
    expect(keyFieldsShown('howdunnit')).toBe(false);
    expect(keyFieldsShown('anthropic')).toBe(true);
    expect(keyFieldsShown('ollama')).toBe(true);
  });
});

describe('the key field', () => {
  it('turns a rejected save into a cleaned sentence, and a saved key into the new status', async () => {
    const bad = await saveKeyCall(() =>
      Promise.reject(new Error("Error invoking remote method 'secrets:set': Error: Storage is not available.")),
    );
    expect(bad).toEqual({ error: 'Storage is not available.' });
    expect(await saveKeyCall(() => Promise.reject(new Error('')))).toEqual({ error: FALLBACK_ERROR });
    expect(await saveKeyCall(() => Promise.resolve({ anthropic: true }))).toEqual({ status: { anthropic: true } });
  });
  it('shows the error as an alert, and nothing when there is none', () => {
    const html = renderToStaticMarkup(React.createElement(KeySaveError, { message: 'Storage is not available.' }));
    expect(html).toMatch(/role="alert"/);
    expect(html).toContain('Storage is not available.');
    expect(renderToStaticMarkup(React.createElement(KeySaveError, { message: null }))).not.toContain('Storage');
  });
});

describe('the settings schema and an empty model', () => {
  it('lets a patch empty the model (a provider with no default has none), and still caps its length', () => {
    expect(settingsPatchSchema.safeParse({ llm: { model: '' } }).success).toBe(true);
    expect(settingsPatchSchema.safeParse({ llm: { model: 'x'.repeat(200) } }).success).toBe(false);
  });
});

describe('the provider-change notice (Settings, Answers)', () => {
  it('shows while a stored key is being replaced or the provider or address changed, only where enabled', () => {
    const at = (o: Partial<Parameters<typeof providerNoticeShown>[0]>) =>
      providerNoticeShown({ enabled: true, destinationChanged: false, hasKey: false, typingKey: false, ...o });
    expect(at({})).toBe(false);
    expect(at({ hasKey: true })).toBe(false);
    expect(at({ typingKey: true })).toBe(false); // a first key, not a replacement
    expect(at({ hasKey: true, typingKey: true })).toBe(true);
    expect(at({ destinationChanged: true })).toBe(true);
    expect(at({ enabled: false, hasKey: true, typingKey: true, destinationChanged: true })).toBe(false);
  });
  it('is drawn as a plain notice, not an alert, and only when shown', () => {
    const html = renderToStaticMarkup(React.createElement(ProviderNotice, { shown: true }));
    expect(html).toContain('data-testid="provider-change-notice"');
    expect(html).toContain(PROVIDER_CHANGE_NOTICE);
    expect(html).not.toContain('role="alert"');
    expect(renderToStaticMarkup(React.createElement(ProviderNotice, { shown: false }))).toBe('');
  });
  it('is not on the Answers fields before anything changed, in Settings or in first-run setup', () => {
    for (const providerNotice of [true, false]) {
      const html = renderToStaticMarkup(
        React.createElement(LlmSection, {
          settings: structuredClone(DEFAULT_SETTINGS),
          update: async () => undefined,
          grouped: providerNotice,
          providerNotice,
        }),
      );
      expect(html).not.toContain('provider-change-notice');
    }
  });
});

describe('the note under the provider list', () => {
  it('names the provider answers still use while the one shown is another, and says nothing otherwise', () => {
    expect(providerInUseNote('howdunnit', 'anthropic', 'Anthropic (Claude)')).toBe(
      'Answers still use Anthropic (Claude).',
    );
    expect(providerInUseNote('anthropic', 'anthropic', 'Anthropic (Claude)')).toBeNull();
    expect(providerInUseNote('howdunnit', 'anthropic', undefined)).toBeNull();
  });
});
