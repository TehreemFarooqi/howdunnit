import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SettingsLoadError } from '../../../src/renderer/app/App';
import { verifyCall, VerifyResultView } from '../../../src/renderer/app/fields/LlmSection';
import { HomeLoadError, HomeView } from '../../../src/renderer/app/home/Home';
import { settingsLoadMessage } from '../../../src/renderer/app/useSettings';
import { settingsSaveMessage } from '../../../src/renderer/common/settings-save';
import { cleanIpcError, FALLBACK_ERROR } from '../../../src/renderer/common/format';
import { MSG_CONNECT_BUSY } from '../../../src/main/services/project/project-connect';

const wrapped = (m: string, channel = 'settings:get'): Error =>
  new Error(`Error invoking remote method '${channel}': Error: ${m}`);
const noop = (): undefined => undefined;

describe('cleanIpcError', () => {
  it('removes the Electron wrapper and the Error prefix', () => {
    expect(cleanIpcError(wrapped('settings.json could not be read.'))).toBe('settings.json could not be read.');
  });
  it('removes a doubly wrapped message', () => {
    expect(cleanIpcError(new Error("Error invoking remote method 'a': Error: Error: Error: deep"))).toBe('deep');
    expect(cleanIpcError(new Error('Error: Error: twice'))).toBe('twice');
  });
  it('keeps a plain Error message and a plain string', () => {
    expect(cleanIpcError(new Error('Index this project first.'))).toBe('Index this project first.');
    expect(cleanIpcError('plain')).toBe('plain');
  });
  it('uses the message of an object that has one, and a sentence for any other object', () => {
    expect(cleanIpcError({ message: 'from an object' })).toBe('from an object');
    expect(cleanIpcError({})).toBe(FALLBACK_ERROR);
    expect(cleanIpcError({ message: 3 })).toBe(FALLBACK_ERROR);
    expect(cleanIpcError(null)).toBe(FALLBACK_ERROR);
    expect(cleanIpcError(undefined)).toBe(FALLBACK_ERROR);
  });
  it('returns the fallback sentence when nothing is left', () => {
    expect(FALLBACK_ERROR.trim()).not.toBe('');
    expect(cleanIpcError(new Error(''))).toBe(FALLBACK_ERROR);
    expect(cleanIpcError(new Error('   '))).toBe(FALLBACK_ERROR);
    expect(cleanIpcError(new Error("Error invoking remote method 'x': Error: "))).toBe(FALLBACK_ERROR);
    expect(cleanIpcError('')).toBe(FALLBACK_ERROR);
  });
});

describe('the settings messages', () => {
  it('shows a cleaned sentence for a load failure and a save failure', () => {
    expect(settingsLoadMessage(wrapped('settings.json could not be read.'))).toBe('settings.json could not be read.');
    expect(settingsSaveMessage(wrapped('model is too long', 'settings:set'))).toContain('model is too long');
    expect(settingsSaveMessage(wrapped('model is too long', 'settings:set'))).not.toContain(
      'Error invoking remote method',
    );
    expect(settingsSaveMessage(new Error(''))).toContain(FALLBACK_ERROR);
    expect(settingsLoadMessage({})).toBe(FALLBACK_ERROR);
  });
});

describe('the settings load-error screen', () => {
  it('shows the cleaned sentence as an alert', () => {
    const html = renderToStaticMarkup(
      React.createElement(SettingsLoadError, { message: 'settings.json could not be read.' }),
    );
    expect(html).toMatch(
      /role="alert"[^>]*data-testid="settings-load-error"|data-testid="settings-load-error"[^>]*role="alert"/,
    );
    expect(html).toContain('settings.json could not be read.');
    expect(html).not.toContain('Error invoking remote method');
  });
});

describe('the connection test result', () => {
  it('cleans a message that still carries the wrapper, and never shows an empty red line', () => {
    const raw = "Error invoking remote method 'provider:verify': Error: Could not reach the provider.";
    const html = renderToStaticMarkup(React.createElement(VerifyResultView, { result: { ok: false, message: raw } }));
    expect(html).toContain('Could not reach the provider.');
    expect(html).not.toContain('Error invoking remote method');
    const empty = renderToStaticMarkup(React.createElement(VerifyResultView, { result: { ok: false } }));
    expect(empty).toContain(FALLBACK_ERROR);
  });
  it('turns a rejected call into a failed result with a readable sentence', async () => {
    const r = await verifyCall(() => Promise.reject(wrapped('The provider is not available.', 'provider:verify')));
    expect(r).toEqual({ ok: false, message: 'The provider is not available.' });
    const e = await verifyCall(() => Promise.reject(new Error('')));
    expect(e).toEqual({ ok: false, message: FALLBACK_ERROR });
    const ok = await verifyCall(() => Promise.resolve({ ok: true }));
    expect(ok).toEqual({ ok: true });
  });
});

describe('the Home errors', () => {
  const home = (connectError: string | null): string =>
    renderToStaticMarkup(
      React.createElement(HomeView, {
        projects: [],
        notes: {},
        progress: null,
        connecting: false,
        connectError,
        onConnect: noop,
        onChanged: noop,
        onAsk: noop,
        onPrepare: noop,
      }),
    );

  it('shows the connect error on the empty Home, in an alert', () => {
    const html = home(MSG_CONNECT_BUSY);
    expect(html).toMatch(/role="alert"[^>]*data-testid="connect-error"|data-testid="connect-error"[^>]*role="alert"/);
    expect(html).toContain(MSG_CONNECT_BUSY);
  });

  it('shows no connect error line when there is none', () => {
    expect(home(null)).not.toContain('connect-error');
  });

  it('shows the load error as an alert under a heading that can take focus', () => {
    const html = renderToStaticMarkup(React.createElement(HomeLoadError));
    expect(html).toMatch(
      /<p[^>]*role="alert"[^>]*data-testid="home-load-error"|<p[^>]*data-testid="home-load-error"[^>]*role="alert"/,
    );
    expect(html).toMatch(/<h1[^>]*tabindex="-1"/);
  });
});
