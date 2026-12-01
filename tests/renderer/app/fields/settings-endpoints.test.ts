import { tempDir } from '../../../helpers/temp';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LlmSection } from '../../../../src/renderer/app/fields/LlmSection';
import { DEFAULT_SETTINGS } from '../../../../src/shared/constants';
import { effectiveAddress } from '../../../../src/shared/provider-endpoints';
import { sanitizeStoredSettings } from '../../../../src/shared/settings-schema';
import type { Settings } from '../../../../src/shared/types';

const h = vi.hoisted(() => ({ dir: '' }));
vi.mock('electron', () => ({ app: { getPath: () => h.dir, isPackaged: true } }));

const STRING_FORM = {
  llm: { endpoints: { ollama: 'http://box:11434', openaiCompatible: { baseURL: 'http://lm:1234/v1', label: 'LM' } } },
};
const NEW = {
  llm: {
    endpoints: {
      ollama: { baseURL: 'http://box:11434' },
      openaiCompatible: { baseURL: 'http://lm:1234/v1', label: 'LM' },
    },
  },
};

beforeEach(() => {
  h.dir = tempDir('howdunnit-endpoints-');
  vi.resetModules();
});

describe('the Ollama address in a stored settings file', () => {
  it('a file with the address as a string loads quietly: the entry is dropped and the default address is used', async () => {
    writeFileSync(join(h.dir, 'settings.json'), JSON.stringify(STRING_FORM));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { settings } = await import('../../../../src/main/services/config/settings');
    expect(log).not.toHaveBeenCalled();
    expect(settings().get().llm.endpoints).toEqual({
      ollama: DEFAULT_SETTINGS.llm.endpoints.ollama,
      openaiCompatible: NEW.llm.endpoints.openaiCompatible,
    });
  });

  it('a file in the new shape loads unchanged, and loading writes nothing', async () => {
    const text = JSON.stringify(NEW);
    writeFileSync(join(h.dir, 'settings.json'), text);
    const { settings } = await import('../../../../src/main/services/config/settings');
    expect(settings().get().llm.endpoints).toEqual(NEW.llm.endpoints);
    expect(readFileSync(join(h.dir, 'settings.json'), 'utf8')).toBe(text);
  });

  it('a whole saved file with projects keeps its Ollama address, on load and after the next save', async () => {
    const saved = {
      ...DEFAULT_SETTINGS,
      llm: { ...DEFAULT_SETTINGS.llm, provider: 'ollama', model: 'qwen3:8b', endpoints: NEW.llm.endpoints },
      projects: [{ id: 'p1', name: 'Shop', path: 'C:\\work\\shop' }],
      activeProjectId: 'p1',
      setupDone: true,
    };
    writeFileSync(join(h.dir, 'settings.json'), JSON.stringify(saved, null, 2));
    const { settings } = await import('../../../../src/main/services/config/settings');
    expect(settings().get().llm.endpoints).toEqual(NEW.llm.endpoints);
    expect(settings().get().projects).toEqual(saved.projects);
    settings().set({ overlay: { opacity: 0.5 } });
    const onDisk = JSON.parse(readFileSync(join(h.dir, 'settings.json'), 'utf8')) as Settings;
    expect(onDisk.llm.endpoints.ollama.baseURL).toBe('http://box:11434');
    expect(onDisk.projects).toEqual(saved.projects);
  });

  it('the default addresses keep the stored shape: each under its key, the compatible one with its label', () => {
    expect(JSON.stringify(DEFAULT_SETTINGS.llm.endpoints)).toBe(
      '{"ollama":{"baseURL":"http://localhost:11434"},"openaiCompatible":{"baseURL":"","label":"OpenAI-compatible"}}',
    );
  });

  it('sanitizing twice gives the same result as once', () => {
    const once = sanitizeStoredSettings(NEW);
    expect(sanitizeStoredSettings(once)).toEqual(once);
    expect(once).toEqual(NEW);
  });

  it('an address that is not an http(s) address is dropped', () => {
    expect(sanitizeStoredSettings({ llm: { endpoints: { ollama: { baseURL: 'file:///etc' } } } })).toEqual({
      llm: { endpoints: { ollama: {} } },
    });
    expect(sanitizeStoredSettings({ llm: { endpoints: { ollama: 'http://box:11434' } } })).toEqual({
      llm: { endpoints: {} },
    });
  });
});

describe('effectiveAddress', () => {
  it('is the configured address, or the descriptor default, or nothing', () => {
    expect(effectiveAddress('ollama', 'http://box:1')).toBe('http://box:1');
    expect(effectiveAddress('ollama', '  ')).toBe('http://localhost:11434');
    expect(effectiveAddress('openai-compatible', '')).toBe('');
    expect(effectiveAddress('openai-compatible', 'http://lm:1/v1')).toBe('http://lm:1/v1');
    expect(effectiveAddress('anthropic', 'http://evil.example')).toBe('');
    expect(effectiveAddress('nope', 'http://x')).toBe('');
  });
});

describe('providerContext', () => {
  const withEndpoints = (provider: string, ollama: string, compat: string): Settings => ({
    ...DEFAULT_SETTINGS,
    llm: {
      ...DEFAULT_SETTINGS.llm,
      provider,
      endpoints: { ollama: { baseURL: ollama }, openaiCompatible: { baseURL: compat, label: 'x' } },
    },
  });

  it('an empty Ollama address gives its default', async () => {
    const { providerContext } = await import('../../../../src/main/services/config/provider-context');
    expect(providerContext('ollama', withEndpoints('ollama', '', '')).baseURL).toBe('http://localhost:11434');
  });
  it('a compatible provider with no address gets no key and no address', async () => {
    const { providerContext } = await import('../../../../src/main/services/config/provider-context');
    expect(providerContext('openai-compatible', withEndpoints('openai-compatible', '', ''))).toEqual({
      apiKey: null,
      baseURL: undefined,
    });
  });
  it('a hosted provider gets no address, whatever the settings carry', async () => {
    const { providerContext } = await import('../../../../src/main/services/config/provider-context');
    const ctx = providerContext('anthropic', withEndpoints('anthropic', 'http://box:1', 'http://lm:1/v1'));
    expect(ctx.baseURL).toBeUndefined();
  });
});

describe('the address field of the answer settings', () => {
  const render = (provider: string): string =>
    renderToStaticMarkup(
      React.createElement(LlmSection, {
        settings: { ...DEFAULT_SETTINGS, llm: { ...DEFAULT_SETTINGS.llm, provider } },
        update: async () => undefined,
      }),
    );

  it('Ollama has one address field and no key field', () => {
    const html = render('ollama');
    expect(html).toContain('>Ollama endpoint<');
    expect(html).not.toContain('>Base URL<');
    expect(html).not.toContain('type="password"');
  });
  it('the compatible provider has Base URL with its placeholder, and a key field', () => {
    const html = render('openai-compatible');
    expect(html).toContain('>Base URL<');
    expect(html).toContain('placeholder="http://localhost:1234/v1"');
    expect(html).not.toContain('>Ollama endpoint<');
    expect(html).toContain('type="password"');
  });
});
