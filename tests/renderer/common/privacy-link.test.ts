import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PrivacyLink, openPrivacy } from '../../../src/renderer/common/PrivacyLink';
import { PrepareSheet } from '../../../src/renderer/app/home/PrepareSheet';
import { MeetingStartView } from '../../../src/renderer/app/meeting/MeetingStart';
import { AboutSection } from '../../../src/renderer/app/settings/sections/AboutSection';
import { prepareDisclosure } from '../../../src/main/services/project/consent-text';
import { meetingDisclosure } from '../../../src/main/services/meeting/meeting-agreement';

const h = vi.hoisted(() => ({ store: true }));
vi.mock('../../../src/shared/flavour', () => ({
  get FLAVOUR() {
    return h.store ? 'store' : 'github';
  },
  accountAvailable: () => h.store,
}));

const noop = (): void => undefined;

const sheet = (): string =>
  renderToStaticMarkup(
    React.createElement(PrepareSheet, {
      disclosure: prepareDisclosure({
        projectName: 'a',
        providerId: 'anthropic',
        providerName: 'Anthropic',
        pricing: 'known',
        fingerprint: 'abcd1234abcd1234',
        notes: { consent: null, blocked: null },
      }),
      error: null,
      submitting: false,
      onPrepare: noop,
      onCancel: noop,
    }),
  );

const meeting = (): string =>
  renderToStaticMarkup(
    React.createElement(MeetingStartView, {
      projectName: 'a',
      state: {
        step: 'ready',
        busy: null,
        error: null,
        disclosure: meetingDisclosure({
          projectId: 'p1',
          projectName: 'a',
          microphone: false,
          autoAnswer: false,
          hideFromScreenShare: false,
          sttProviderId: 'deepgram',
          sttName: 'Deepgram',
          providerName: 'Anthropic',
          answersHost: null,
          answersHere: false,
          warmsCache: false,
          destination: 'd',
          hasKey: true,
        }),
      },
      settingsMicrophone: false,
      settingsAutoAnswer: false,
      settingsHideFromScreenShare: false,
      onNeedsKey: noop,
      onBack: noop,
      onMicrophone: noop,
      onAutoAnswer: noop,
      onHideFromScreenShare: noop,
      onAgree: noop,
      onOpenSettings: noop,
      onRetry: noop,
    }),
  );

const about = (): string => renderToStaticMarkup(React.createElement(AboutSection));

const link = /<button type="button"[^>]*>Privacy<\/button>/;

describe('the Privacy link', () => {
  beforeEach(() => {
    h.store = true;
  });

  it.each([
    ['the prepare sheet', sheet],
    ['the Start a meeting screen', meeting],
    ['Settings, About', about],
  ])('is a button on %s in the account build, and absent in the free build', (_, draw) => {
    expect(draw()).toMatch(link);
    h.store = false;
    expect(draw()).not.toMatch(link);
  });

  it('is inside the prepare dialog, after the details, where Tab is held', () => {
    const html = sheet();
    const dialog = html.slice(html.indexOf('role="dialog"'), html.lastIndexOf('</section>'));
    expect(dialog.slice(dialog.indexOf('</details>'))).toMatch(link);
  });

  it('asks main for the privacy page and nothing else', async () => {
    const accountOpenWeb = vi.fn(async () => undefined);
    const said = vi.fn();
    await openPrivacy({ accountOpenWeb }, said);
    expect(accountOpenWeb).toHaveBeenCalledExactlyOnceWith('privacy');
    expect(said.mock.calls).toEqual([[null]]);
  });

  it('gives the reason when the page could not be opened', async () => {
    const said = vi.fn();
    const refused = new Error("Error invoking remote method 'account:open-web': Error: No browser.");
    await openPrivacy({ accountOpenWeb: async () => Promise.reject(refused) }, said);
    expect(said).toHaveBeenLastCalledWith('No browser.');
  });

  it('draws nothing but the button until a press fails', () => {
    expect(renderToStaticMarkup(React.createElement(PrivacyLink))).not.toContain('role="alert"');
  });
});
