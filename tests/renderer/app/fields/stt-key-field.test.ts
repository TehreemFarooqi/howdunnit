import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SttSection } from '../../../../src/renderer/app/fields/SttSection';
import { sttNameFor } from '../../../../src/renderer/app/fields/use-stt-name';
import { DEFAULT_SETTINGS } from '../../../../src/shared/constants';
import { sttNeedsKeyField } from '../../../../src/renderer/app/fields/stt-key-field';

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
  const render = (llmProvider: string): string =>
    renderToStaticMarkup(
      React.createElement(SttSection, {
        settings: { ...DEFAULT_SETTINGS, llm: { ...DEFAULT_SETTINGS.llm, provider: llmProvider } },
        update: async () => undefined,
      }),
    );
  it('names the speech provider in a note while answers use the account, and has no note otherwise', () => {
    const name = sttNameFor(DEFAULT_SETTINGS.stt.provider, {});
    const note = (html: string): string | undefined =>
      /<p[^>]*data-testid="stt-account-note"[^>]*>([\s\S]*?)<\/p>/.exec(html)?.[1];
    expect(note(render('howdunnit'))).toContain(name);
    expect(note(render('anthropic'))).toBeUndefined();
  });
});
