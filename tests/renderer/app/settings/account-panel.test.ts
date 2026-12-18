import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  AccountPanel,
  AccountPanelView,
  hasAccountProvider,
  type AccountPanelViewProps,
} from '../../../../src/renderer/app/settings/AccountPanel';
import { HostedConfirm, type HostedConfirmProps } from '../../../../src/renderer/app/settings/HostedConfirm';
import {
  CODE_ERRORS,
  accountState,
  codeErrorSentence,
  afterConfirmClose,
  focusRequest,
  settleFocusRequest,
  codeToSend,
  confirmOpenCount,
  confirmUse,
  useAccountAtOnce,
  modalKey,
  setupAccountStatus,
  unavailableSentence,
  openConfirm,
  nextSignInProgress,
  planStepOpen,
  endsSignIn,
  watchSignInExpiry,
  type ConfirmApi,
  type SignInEvent,
  type SignInProgress,
} from '../../../../src/renderer/app/settings/account-flow';
import { ACCOUNT_SENTENCES } from '../../../../src/shared/account-reasons';
import { servicesNamedIn } from '../../../helpers/account-wording';
import type { AccountStatus, ProviderInfo } from '../../../../src/shared/types';

// There is no DOM in this suite, so a screen is drawn to markup and read back by role and accessible name: a button by its text, a field by
// its label, a dialog by the heading it is labelled by, a description by the id a control points at. Nothing here pins copy or layout.
const html = (el: React.ReactElement): string => renderToStaticMarkup(el);
// The text of React's own static markup: the pieces between its tags, joined, with its escapes undone. React escapes `<` in text,
// so every `<` in the markup opens one of its tags. This reads our components' output and never cleans untrusted HTML.
const strip = (s: string): string =>
  s
    .split(/<[^>]*>/)
    .join('')
    .replace(/&amp;|&#x27;|&quot;/g, (m) => ({ '&amp;': '&', '&#x27;': "'", '&quot;': '"' })[m]!);

interface Found {
  attrs: string;
  text: string;
}
const all = (markup: string, tag: string): Found[] =>
  [...markup.matchAll(new RegExp(`<${tag}\\b([^>]*)>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => ({
    attrs: m[1],
    text: strip(m[2]).trim(),
  }));
const buttonNamed = (markup: string, name: string): Found | undefined =>
  all(markup, 'button').find((b) => b.text === name);
const attr = (f: Found | undefined, name: string): string | undefined =>
  new RegExp(`\\s${name}="([^"]*)"`).exec(f?.attrs ?? '')?.[1];
const isDisabled = (f: Found | undefined): boolean => / disabled(=|\s|$)/.test(f?.attrs ?? '');
/** A busy button keeps focus: it is aria-disabled, not disabled. */
const isBusyGrey = (f: Found | undefined): boolean => attr(f, 'aria-disabled') === 'true' && !isDisabled(f);
/** The text of the element with this id. */
const textOfId = (markup: string, id: string | undefined): string | undefined =>
  id === undefined
    ? undefined
    : strip(new RegExp(`id="${id}"[^>]*>([\\s\\S]*?)</(p|h2|span|div)>`).exec(markup)?.[1] ?? '').trim();
/** The input a label with this text belongs to. */
const inputLabelled = (markup: string, label: string): { attrs: string } | undefined => {
  const l = [...markup.matchAll(/<label\b[^>]*for="([^"]*)"[^>]*>([\s\S]*?)<\/label>/g)].find(
    (m) => strip(m[2]).trim() === label,
  );
  if (!l) return undefined;
  const m = new RegExp(`<input\\b([^>]*\\sid="${l[1]}"[^>]*)>`).exec(markup);
  return m ? { attrs: m[1] } : undefined;
};

const noop = (): void => undefined;
const view = (over: Partial<AccountPanelViewProps> = {}): AccountPanelViewProps => ({
  status: { signedIn: false },
  statusError: null,
  inUse: false,
  code: '',
  onCode: noop,
  codeError: null,
  busy: false,
  actionError: null,
  signInStarted: false,
  onSignIn: noop,
  onUseCode: noop,
  onSignOut: noop,
  onUse: noop,
  onRetry: noop,
  ...over,
});
const signedIn = (status: 'pending' | 'active' | 'stopped'): AccountStatus => ({
  signedIn: true,
  email: 'dev@example.com',
  status,
  plan: status === 'active' ? { id: 'starter', name: 'Starter' } : null,
  limits:
    status === 'active'
      ? { meetingMinutes: 240, typedQuestions: 500, newPages: 30, pageUpdates: 60, projects: 2 }
      : null,
  used: { meetingMinutes: 0, typedQuestions: 0, newPages: 0, pageUpdates: 0 },
  resetsAt: '2027-01-01T00:00:00.000Z',
  projectsConnected: 1,
});
const panel = (over: Partial<AccountPanelViewProps> = {}): string =>
  html(React.createElement(AccountPanelView, view(over)));

/** The text inside each live region (role="status"). */
const liveRegions = (markup: string): string[] =>
  [...markup.matchAll(/<span\b[^>]*role="status"[^>]*>([\s\S]*?)<\/span>/g)].map((m) => strip(m[1]).trim());
/** The markup with the live region taken out: what is drawn for the eye. */
const outsideRegion = (markup: string): string => markup.replace(/<span\b[^>]*role="status"[^>]*>[\s\S]*?<\/span>/, '');

describe('the account panel, sign-in progress', () => {
  it('has a live region that is empty until the sign-in was started, and then says so', () => {
    expect(liveRegions(panel()).join('')).toBe('');
    expect(liveRegions(panel({ signInStarted: true })).join('')).not.toBe('');
  });
  it('turns the Sign in button into a link that opens the page again once the sign-in was started', () => {
    const idle = panel();
    const waiting = panel({ signInStarted: true });
    expect(attr(buttonNamed(idle, 'Sign in'), 'class')).toContain('hd-btn--primary');
    expect(buttonNamed(waiting, 'Sign in')).toBeUndefined();
    const again = buttonNamed(waiting, 'Open the sign-in page again');
    expect(again).toBeDefined();
    expect(attr(again, 'class')).toContain('hd-btn--link');
    expect(attr(again, 'class')).not.toContain('hd-btn--primary');
    expect(isDisabled(again)).toBe(false);
    expect(isBusyGrey(buttonNamed(panel({ signInStarted: true, busy: true }), 'Open the sign-in page again'))).toBe(
      true,
    );
  });
  it('shows one short line for the eye while waiting, and not otherwise', () => {
    const waiting = strip(outsideRegion(panel({ signInStarted: true })));
    const idle = strip(outsideRegion(panel()));
    expect(waiting).not.toBe(idle);
  });
  it('shows no waiting text once signed in, even if the sign-in was marked started', () => {
    const m = panel({ status: signedIn('active'), signInStarted: true });
    expect(liveRegions(m)).toHaveLength(1);
    expect(m).toBe(panel({ status: signedIn('active') }));
  });
  it('draws one live region in every state, before everything else in the group', () => {
    for (const over of [
      {},
      { signInStarted: true },
      { status: signedIn('active') },
      { status: { signedIn: true, unavailable: 'unreadable' } as AccountStatus },
      { status: null },
    ]) {
      const m = panel(over);
      expect([...m.matchAll(/role="status"/g)]).toHaveLength(1);
      expect(
        /<span\b[^>]*class="hd-visually-hidden"[^>]*role="status"|<span\b[^>]*role="status"[^>]*class="hd-visually-hidden"/.test(
          m,
        ),
      ).toBe(true);
      const body = m.slice(m.indexOf('role="status"'));
      expect(m.slice(0, m.indexOf('role="status"'))).not.toMatch(/<(button|input|p)\b/);
      expect(body).toBeTruthy();
    }
  });
  it('keeps the Paste code field while waiting', () => {
    expect(inputLabelled(panel({ signInStarted: true }), 'Paste code')).toBeDefined();
  });
  it('announces being signed in without the email, and shows the email once, for the eye', () => {
    const m = panel({ status: signedIn('active') });
    expect(liveRegions(m)[0]).not.toBe('');
    expect(liveRegions(m)[0]).not.toContain('dev@example.com');
    expect(m.split('dev@example.com')).toHaveLength(2);
  });
  it('announces and shows the sentence of an unavailable state', () => {
    const m = panel({ status: { signedIn: true, unavailable: 'hosted_paused' } });
    expect(liveRegions(m)[0]).toContain(ACCOUNT_SENTENCES.hosted_paused);
    expect(strip(outsideRegion(m))).toContain(ACCOUNT_SENTENCES.hosted_paused);
  });
});

describe('the account panel, signed out', () => {
  it('has a Sign in button and no Paste code field before a sign-in waits, and no signed-in controls', () => {
    const m = panel();
    expect(isDisabled(buttonNamed(m, 'Sign in'))).toBe(false);
    expect(inputLabelled(m, 'Paste code')).toBeUndefined();
    expect(buttonNamed(m, 'Use code')).toBeUndefined();
    expect(buttonNamed(m, 'Sign out')).toBeUndefined();
    expect(buttonNamed(m, 'Use Howdunnit account for answers')).toBeUndefined();
  });

  it('keeps Use code disabled until the field has something other than blanks', () => {
    expect(isDisabled(buttonNamed(panel({ signInStarted: true, code: '' }), 'Use code'))).toBe(true);
    expect(isDisabled(buttonNamed(panel({ signInStarted: true, code: '   ' }), 'Use code'))).toBe(true);
    expect(isDisabled(buttonNamed(panel({ signInStarted: true, code: 'ABCD-1234' }), 'Use code'))).toBe(false);
    expect(isBusyGrey(buttonNamed(panel({ signInStarted: true, code: 'ABCD-1234', busy: true }), 'Use code'))).toBe(
      true,
    );
  });

  it('shows a refused code as an alert the field points at, and no pointer when there is none', () => {
    const sentence = codeErrorSentence('bad-code');
    const m = panel({ signInStarted: true, code: 'x', codeError: sentence });
    const field = inputLabelled(m, 'Paste code');
    const described = attr(field as Found, 'aria-describedby');
    expect(described).toBeTruthy();
    expect(textOfId(m, described)).toBe(sentence);
    expect(/role="alert"[^>]*id="|id="[^"]*"[^>]*role="alert"/.test(m)).toBe(true);
    expect(attr(field as Found, 'aria-invalid')).toBe('true');
    expect(
      attr(inputLabelled(panel({ signInStarted: true, code: 'x' }), 'Paste code') as Found, 'aria-describedby'),
    ).toBeUndefined();
  });

  it('gives each refusal reason its own sentence and an unknown reason a plain one', () => {
    const sentences = Object.values(CODE_ERRORS);
    expect(new Set(sentences).size).toBe(sentences.length);
    const drawn = Object.keys(CODE_ERRORS).map((reason) => codeErrorSentence(reason));
    expect(new Set(drawn).size).toBe(drawn.length);
    expect(codeErrorSentence('a-reason-from-a-newer-server').length).toBeGreaterThan(10);
  });

  it('says why when the state could not be read, and offers to try again', () => {
    const m = panel({ status: null, statusError: 'The server could not be reached.' });
    expect(m).toContain('The server could not be reached.');
    expect(isDisabled(buttonNamed(m, 'Try again'))).toBe(false);
    expect(isBusyGrey(buttonNamed(panel({ status: null, statusError: 'x', busy: true }), 'Try again'))).toBe(true);
  });
});

describe('the account panel, signed in but the state not available', () => {
  it.each(['hosted_paused', 'account_stopped', 'rate_limited'] as const)(
    'says the sentence of the server code %s, keeps Sign out, and offers Try again',
    (unavailable) => {
      const m = panel({ status: { signedIn: true, unavailable } });
      expect(strip(m)).toContain(ACCOUNT_SENTENCES[unavailable]);
      expect(isDisabled(buttonNamed(m, 'Sign out'))).toBe(false);
      expect(isDisabled(buttonNamed(m, 'Try again'))).toBe(false);
      expect(buttonNamed(m, 'Use Howdunnit account for answers')).toBeUndefined();
      expect(buttonNamed(m, 'Sign in')).toBeUndefined();
    },
  );

  it('a read that failed some other way says so, and keeps Sign out and Try again', () => {
    const m = panel({ status: { signedIn: true, unavailable: 'unreadable' } });
    expect(strip(m)).toContain(unavailableSentence('unreadable'));
    expect(unavailableSentence('unreadable')).not.toBe(unavailableSentence('hosted_paused'));
    expect(isDisabled(buttonNamed(m, 'Sign out'))).toBe(false);
    expect(isDisabled(buttonNamed(m, 'Try again'))).toBe(false);
  });

  it('greys both while a request is on its way', () => {
    const m = panel({ status: { signedIn: true, unavailable: 'unreadable' }, busy: true });
    expect(isBusyGrey(buttonNamed(m, 'Sign out'))).toBe(true);
    expect(isBusyGrey(buttonNamed(m, 'Try again'))).toBe(true);
  });

  it('first-run setup sees each state apart: loading or signed out, a usable state, a paused or refused account, an unreadable one', () => {
    expect(setupAccountStatus(null)).toBe('signed-out');
    expect(setupAccountStatus({ signedIn: false })).toBe('signed-out');
    expect(setupAccountStatus(signedIn('active'))).toBe('active');
    expect(setupAccountStatus(signedIn('pending'))).toBe('pending');
    expect(setupAccountStatus({ signedIn: true, unavailable: 'account_stopped' })).toBe('stopped');
    expect(setupAccountStatus({ signedIn: true, unavailable: 'account_pending' })).toBe('pending');
    expect(setupAccountStatus({ signedIn: true, unavailable: 'hosted_paused' })).toBe('unavailable');
    expect(setupAccountStatus({ signedIn: true, unavailable: 'not_signed_in' })).toBe('signed-out');
    expect(setupAccountStatus({ signedIn: true, unavailable: 'unreadable' })).toBe('unreadable');
  });
});

describe('the account panel, signed in', () => {
  it('shows the email and Sign out, and no sign-in controls', () => {
    const m = panel({ status: signedIn('active') });
    expect(strip(m)).toContain('dev@example.com');
    expect(isDisabled(buttonNamed(m, 'Sign out'))).toBe(false);
    expect(buttonNamed(m, 'Sign in')).toBeUndefined();
    expect(inputLabelled(m, 'Paste code')).toBeUndefined();
  });

  it('offers the switch to the account when the account is active', () => {
    const b = buttonNamed(panel({ status: signedIn('active') }), 'Use Howdunnit account for answers');
    expect(b).toBeDefined();
    expect(isDisabled(b)).toBe(false);
  });

  it('offers the switch for a new (pending) account like an active one, with no state sentence', () => {
    const m = panel({ status: signedIn('pending') });
    const b = buttonNamed(m, 'Use Howdunnit account for answers');
    expect(isDisabled(b)).toBe(false);
    expect(accountState('pending')).toMatchObject({ canUse: true, reason: null });
    expect(strip(m)).not.toMatch(/not open/i);
  });

  it.each(['stopped'] as const)('greys out the switch while the account is %s, with the reason tied to it', (state) => {
    const m = panel({ status: signedIn(state) });
    const b = buttonNamed(m, 'Use Howdunnit account for answers');
    expect(isDisabled(b)).toBe(true);
    expect(textOfId(m, attr(b, 'aria-describedby'))).toBe(accountState(state).reason);
    expect(accountState(state).canUse).toBe(false);
  });

  it('a stopped account that answers use says so and offers own keys and Sign out, not "Answers use this account"', () => {
    const onOwnKeys = vi.fn();
    const m = panel({ status: signedIn('stopped'), inUse: true, onOwnKeys });
    expect(strip(outsideRegion(m))).toContain(ACCOUNT_SENTENCES.account_stopped);
    expect(strip(m)).not.toContain('Answers use this account.');
    expect(buttonNamed(m, 'Use your own API keys')).toBeDefined();
    expect(buttonNamed(m, 'Sign out')).toBeDefined();
    expect(buttonNamed(m, 'Use Howdunnit account for answers')).toBeUndefined();
    expect(strip(panel({ status: signedIn('active'), inUse: true }))).toContain('Answers use this account.');
  });

  it('does not offer the switch when answers already use the account', () => {
    const m = panel({ status: signedIn('active'), inUse: true });
    expect(buttonNamed(m, 'Use Howdunnit account for answers')).toBeUndefined();
    expect(buttonNamed(m, 'Sign out')).toBeDefined();
  });

  it('disables the buttons while a request is on its way', () => {
    const m = panel({ status: signedIn('active'), busy: true });
    expect(isBusyGrey(buttonNamed(m, 'Sign out'))).toBe(true);
    expect(isBusyGrey(buttonNamed(m, 'Use Howdunnit account for answers'))).toBe(true);
  });

  it('announces a failed action', () => {
    const m = panel({ status: signedIn('active'), actionError: 'A meeting is running.' });
    expect(m).toMatch(/role="alert"/);
    expect(strip(m)).toContain('A meeting is running.');
  });
});

describe('the panel is drawn only for the account provider', () => {
  const p = (id: string): ProviderInfo => ({ id, displayName: id, needsApiKey: false });
  const draw = (providers: ProviderInfo[], chosen: boolean): string =>
    html(React.createElement(AccountPanel, { providers, chosen, inUse: false }));

  it('draws nothing when the provider list has no Howdunnit account, chosen or not', () => {
    const list = [p('anthropic'), p('openai')];
    expect(hasAccountProvider(list)).toBe(false);
    expect(draw(list, true)).toBe('');
    expect(draw(list, false)).toBe('');
  });

  it('draws nothing until the account is the provider chosen on the screen', () => {
    const list = [p('anthropic'), p('howdunnit')];
    expect(hasAccountProvider(list)).toBe(true);
    expect(draw(list, false)).toBe('');
    expect(draw(list, true)).not.toBe('');
  });
});

describe('the confirmation dialog', () => {
  const props = (over: Partial<HostedConfirmProps> = {}): HostedConfirmProps => ({
    projects: [
      { id: 'a1', name: 'payments-api' },
      { id: 'b2', name: 'web & admin' },
    ],
    notice: null,
    error: null,
    submitting: false,
    onConfirm: noop,
    onCancel: noop,
    focusKey: 1,
    ...over,
  });
  const dialog = (over: Partial<HostedConfirmProps> = {}): string =>
    html(React.createElement(HostedConfirm, props(over)));

  it('is a modal dialog named by its heading', () => {
    const m = dialog();
    const d = /<section\b([^>]*role="dialog"[^>]*)>/.exec(m)?.[1] ?? '';
    expect(d).toContain('aria-modal="true"');
    const labelledBy = /aria-labelledby="([^"]*)"/.exec(d)?.[1];
    expect(textOfId(m, labelledBy)).toBeTruthy();
    expect(textOfId(m, /aria-describedby="([^"]*)"/.exec(d)?.[1])).toMatch(/Howdunnit account/);
  });

  it('its description says everything goes to the Howdunnit account and names no service underneath', () => {
    const m = dialog();
    const d = /<section\b([^>]*role="dialog"[^>]*)>/.exec(m)?.[1] ?? '';
    const id = /aria-describedby="([^"]*)"/.exec(d)?.[1];
    // The description is a block of paragraphs: read up to the end of its block.
    const block = strip(new RegExp(`id="${id}"[^>]*>([\\s\\S]*?)</div>`).exec(m)?.[1] ?? '');
    expect(block).toContain('Howdunnit account');
    expect(servicesNamedIn(block)).toEqual([]);
  });
  it('lists the projects it was given by name, and nothing else as a list item', () => {
    const items = all(dialog(), 'li').map((i) => i.text);
    expect(items).toEqual(['payments-api', 'web & admin']);
  });

  it('says so when no project is prepared, with no list', () => {
    const m = dialog({ projects: [] });
    expect(all(m, 'li')).toEqual([]);
    expect(buttonNamed(m, 'Use Howdunnit account')).toBeDefined();
  });

  it('has Use Howdunnit account and Cancel, both off while the request is on its way', () => {
    expect(isDisabled(buttonNamed(dialog(), 'Use Howdunnit account'))).toBe(false);
    expect(isDisabled(buttonNamed(dialog(), 'Cancel'))).toBe(false);
    const busy = dialog({ submitting: true });
    expect(isDisabled(buttonNamed(busy, 'Use Howdunnit account'))).toBe(true);
    expect(isDisabled(buttonNamed(busy, 'Cancel'))).toBe(true);
  });

  it('shows a changed list notice and an error as announced lines', () => {
    const m = dialog({ notice: 'The list changed.', error: 'Nothing was switched.' });
    expect(m).toMatch(/role="status"/);
    expect(m).toMatch(/role="alert"/);
    expect(strip(m)).toContain('The list changed.');
    expect(strip(m)).toContain('Nothing was switched.');
  });
});

describe('modalKey', () => {
  it('cancels on Escape, unless a request is on its way', () => {
    expect(modalKey({ key: 'Escape', shift: false, count: 2, current: 0, submitting: false })).toEqual({
      type: 'cancel',
    });
    expect(modalKey({ key: 'Escape', shift: false, count: 2, current: 0, submitting: true })).toBeNull();
  });

  it('keeps Tab inside the dialog, wrapping at both ends', () => {
    const tab = (current: number, shift = false) =>
      modalKey({ key: 'Tab', shift, count: 3, current, submitting: false });
    expect(tab(0)).toEqual({ type: 'focus', index: 1 });
    expect(tab(2)).toEqual({ type: 'focus', index: 0 });
    expect(tab(0, true)).toEqual({ type: 'focus', index: 2 });
    expect(tab(-1)).toEqual({ type: 'focus', index: 0 });
    expect(tab(-1, true)).toEqual({ type: 'focus', index: 2 });
  });

  it('ignores other keys, and Tab when nothing inside can take focus', () => {
    expect(modalKey({ key: 'a', shift: false, count: 3, current: 0, submitting: false })).toBeNull();
    expect(modalKey({ key: 'Tab', shift: false, count: 0, current: -1, submitting: false })).toBeNull();
  });
});

describe('the confirmation flow', () => {
  const shown = [
    { id: 'a1', name: 'payments-api' },
    { id: 'b2', name: 'web' },
  ];
  const api = (over: Partial<ConfirmApi> = {}): ConfirmApi => ({
    accountHostedProjects: vi.fn(async () => shown),
    accountUse: vi.fn(async () => ({ ok: true as const })),
    ...over,
  });

  it('opens with the projects main listed', async () => {
    expect(await openConfirm(api())).toEqual({
      state: { step: 'open', projects: shown, notice: null, error: null },
    });
  });

  it('says why when the list cannot be read, without the transport wrapper', async () => {
    const r = await openConfirm(
      api({
        accountHostedProjects: vi.fn(async () =>
          Promise.reject(new Error("Error invoking remote method 'x': Error: A meeting is running.")),
        ),
      }),
    );
    expect(r).toEqual({ error: 'A meeting is running.' });
  });

  it('confirming sends exactly the ids that were shown, in order', async () => {
    const a = api();
    expect(await confirmUse(a, shown)).toEqual({ kind: 'used' });
    expect(a.accountUse).toHaveBeenCalledOnce();
    expect(a.accountUse).toHaveBeenCalledWith(['a1', 'b2']);
  });

  it('when the list changed, reads it again and shows it again, switching nothing', async () => {
    const fresh = [...shown, { id: 'c3', name: 'new-service' }];
    const a = api({
      accountUse: vi.fn(async () => ({ ok: false as const, reason: 'projects-changed' as const })),
      accountHostedProjects: vi.fn(async () => fresh),
    });
    const r = await confirmUse(a, shown);
    expect(r.kind).toBe('stay');
    if (r.kind !== 'stay') return;
    expect(r.state).toMatchObject({ step: 'open', projects: fresh, error: null });
    expect(r.state.step === 'open' && r.state.notice).toBeTruthy();
    expect(a.accountUse).toHaveBeenCalledOnce();
  });

  it('closes and asks for the account state again when the person is signed out', async () => {
    const a = api({ accountUse: vi.fn(async () => ({ ok: false as const, reason: 'not-signed-in' as const })) });
    expect(await confirmUse(a, shown)).toEqual({ kind: 'signed-out' });
  });

  it('keeps the dialog open with the same list and a sentence when the call is refused', async () => {
    const a = api({
      accountUse: vi.fn(async () =>
        Promise.reject(new Error("Error invoking remote method 'account:use': Error: A meeting is running.")),
      ),
    });
    const r = await confirmUse(a, shown);
    expect(r).toEqual({
      kind: 'stay',
      state: { step: 'open', projects: shown, notice: null, error: 'A meeting is running.' },
    });
  });
});

describe('using the account at once in setup', () => {
  const api = (projects: { id: string; name: string }[]): ConfirmApi => ({
    accountHostedProjects: vi.fn(async () => projects),
    accountUse: vi.fn(async () => ({ ok: true as const })),
  });
  it('switches answers to the account with no ids when no project is prepared', async () => {
    const a = api([]);
    expect(await useAccountAtOnce(a)).toEqual({ kind: 'used' });
    expect(a.accountUse).toHaveBeenCalledOnce();
    expect(a.accountUse).toHaveBeenCalledWith([]);
  });
  it('leaves a prepared project to the confirmation and switches nothing', async () => {
    const a = api([{ id: 'a1', name: 'payments-api' }]);
    expect(await useAccountAtOnce(a)).toEqual({ kind: 'needs-confirmation' });
    expect(a.accountUse).not.toHaveBeenCalled();
  });
});

describe('where focus goes around the confirmation', () => {
  it('after a switch that worked it goes to Sign out, since the button that opened the dialog is gone', () => {
    expect(afterConfirmClose('used')).toBe('sign-out');
  });
  it('after a cancel it returns to the opener', () => {
    expect(afterConfirmClose('cancelled')).toBe('opener');
  });
  it('a sign-out found while confirming leaves nothing to return to: the Sign in button', () => {
    expect(afterConfirmClose('signed-out')).toBe('sign-in');
  });
  it('the dialog heading takes focus again each time the dialog is opened or its list is shown again', () => {
    expect(confirmOpenCount(0, { step: 'closed' }, { step: 'open', projects: [], notice: null, error: null })).toBe(1);
    const open = { step: 'open' as const, projects: [], notice: null, error: null };
    expect(confirmOpenCount(1, open, { ...open, notice: 'changed' })).toBe(2);
    expect(confirmOpenCount(1, open, { step: 'submitting', projects: [] })).toBe(1);
    expect(confirmOpenCount(1, { step: 'submitting', projects: [] }, { ...open, error: 'x' })).toBe(2);
    expect(confirmOpenCount(2, open, { step: 'closed' })).toBe(2);
  });
});

describe('the pasted code', () => {
  it('is sent without the blanks around it', () => {
    expect(codeToSend('  ABCD\n')).toBe('ABCD');
  });
  it('the field takes at most what the channel accepts', () => {
    const m = panel({ signInStarted: true, code: 'x' });
    expect(attr(inputLabelled(m, 'Paste code') as Found, 'maxLength')).toBe('200');
  });
});

describe('focus after the confirmation closes', () => {
  const both = { signOut: true, signIn: true };
  const none = { signOut: false, signIn: false };
  it('hands focus over once the control it asked for is drawn', () => {
    expect(focusRequest(null, both, 0)).toEqual({ focus: null, keep: false });
    expect(focusRequest({ target: 'sign-in', since: 0 }, { signOut: true, signIn: false }, 0)).toEqual({
      focus: null,
      keep: true,
    });
    expect(focusRequest({ target: 'sign-in', since: 0 }, both, 0)).toEqual({ focus: 'sign-in', keep: false });
  });
  it('is one shot: once the next status read has settled it is dropped, drawn control or not', () => {
    expect(focusRequest({ target: 'sign-in', since: 0 }, none, 1)).toEqual({ focus: null, keep: false });
    expect(focusRequest({ target: 'sign-out', since: 2 }, none, 2)).toEqual({ focus: null, keep: true });
    expect(focusRequest({ target: 'sign-out', since: 2 }, none, 3)).toEqual({ focus: null, keep: false });
    expect(focusRequest({ target: 'sign-in', since: 0 }, both, 1)).toEqual({ focus: 'sign-in', keep: false });
  });
});

describe('a focus request made while an earlier draw is still being settled', () => {
  const made = { target: 'sign-out', since: 3 } as const;
  it('survives: only the request that draw saw is cleared', () => {
    // The draw before the request was made settles after it: it saw no request, and must not clear the one just made.
    expect(settleFocusRequest(made, null, false)).toBe(made);
  });
  it('clears the request that was seen and handed over', () => {
    expect(settleFocusRequest(made, made, false)).toBeNull();
  });
  it('keeps the request that is still waiting for its control', () => {
    expect(settleFocusRequest(made, made, true)).toBe(made);
  });
  it('leaves no request alone', () => {
    expect(settleFocusRequest(null, null, false)).toBeNull();
  });
});

describe('sign-in progress', () => {
  const run = (events: SignInEvent[]): SignInProgress =>
    events.reduce<SignInProgress>((p, e) => nextSignInProgress(p, e), 'idle');
  it('waits once the sign-in has started', () => {
    expect(run(['started'])).toBe('waiting');
  });
  it('stops waiting when a read shows signed in', () => {
    expect(run(['started', 'read-signed-in'])).toBe('done');
  });
  it('does not wait when the start is answered after a read already showed signed in', () => {
    expect(run(['read-signed-in', 'started'])).toBe('done');
  });
  it('does not wait after a sign-out', () => {
    expect(run(['started', 'signed-out'])).toBe('idle');
    expect(run(['read-signed-in', 'signed-out', 'read-signed-out'])).toBe('idle');
  });
  it('does not wait after a failed start, and a read that shows signed out keeps a wait going', () => {
    expect(run(['started', 'start-failed'])).toBe('idle');
    expect(run(['started', 'read-signed-out'])).toBe('waiting');
  });
  it('can start again after being signed out elsewhere', () => {
    expect(run(['read-signed-in', 'read-signed-out', 'started'])).toBe('waiting');
  });
});

describe('a sign-in that ended', () => {
  const run = (events: SignInEvent[]): SignInProgress =>
    events.reduce<SignInProgress>((p, e) => nextSignInProgress(p, e), 'idle');
  it('moves from waiting to ended only while waiting, and a new sign-in can start again', () => {
    for (const event of ['expired', 'code-spent'] as const) {
      expect(run(['started', event])).toBe('ended');
      expect(run([event])).toBe('idle');
      expect(run(['read-signed-in', event])).toBe('done');
      expect(run(['started', event, 'started'])).toBe('waiting');
    }
    expect(run(['started', 'expired', 'start-failed'])).toBe('idle');
  });
  it.each(['code-refused', 'server', 'superseded', 'no-sign-in', 'expired'])('%s ends the sign-in', (reason) => {
    expect(endsSignIn(reason)).toBe(true);
  });
  it.each(['bad-code', 'meeting-running', 'a-reason-from-a-newer-server'])(
    '%s leaves the sign-in waiting',
    (reason) => {
      expect(endsSignIn(reason)).toBe(false);
    },
  );
  it.each(['code-refused', 'server', 'superseded', 'no-sign-in', 'expired'])(
    'draws %s with its sentence, no waiting line, Sign in as the primary button and no Paste code',
    (reason) => {
      const sentence = codeErrorSentence(reason);
      const m = panel({ signInEnded: true, codeError: sentence });
      expect(strip(outsideRegion(m))).toContain(sentence);
      expect(strip(outsideRegion(m))).not.toContain('Finish signing in');
      expect(liveRegions(m)[0]).toBe(sentence);
      const b = buttonNamed(m, 'Sign in');
      expect(attr(b, 'class')).toContain('hd-btn--primary');
      expect(isDisabled(b)).toBe(false);
      expect(textOfId(m, attr(b, 'aria-describedby'))).toBe(sentence);
      expect(buttonNamed(m, 'Open the sign-in page again')).toBeUndefined();
      expect(buttonNamed(m, 'Use code')).toBeUndefined();
      expect(inputLabelled(m, 'Paste code')).toBeUndefined();
    },
  );
  it('names the button the panel has: Create account when that was the intent', () => {
    const sentence = codeErrorSentence('code-refused', 'Create account');
    expect(sentence).toContain('Create account again');
    const m = panel({ signInEnded: true, codeError: sentence, signInLabel: 'Create account' });
    expect(buttonNamed(m, 'Create account')).toBeDefined();
    expect(buttonNamed(m, 'Sign in')).toBeUndefined();
    expect(codeErrorSentence('server')).toContain('sign in again');
    expect(codeErrorSentence('server', 'Create account')).toContain('create account again');
    for (const reason of Object.keys(CODE_ERRORS)) expect(codeErrorSentence(reason)).not.toMatch(/[{}]/);
  });
  it('puts Back in the action row beside the button, as a link, while waiting and after an end', () => {
    const back = { label: 'Back', onClick: noop, testId: 'welcome-back' };
    for (const over of [{ signInStarted: true }, { signInEnded: true, codeError: 'x' }, {}]) {
      const m = panel({ ...over, back });
      const b = buttonNamed(m, 'Back');
      expect(attr(b, 'class')).toContain('hd-btn--link');
      expect(attr(b, 'data-testid')).toBe('welcome-back');
    }
    expect(buttonNamed(panel(), 'Back')).toBeUndefined();
  });
  it('shows the sign-in button as busy, not disabled, so it keeps focus', () => {
    const m = panel({ signInEnded: true, codeError: 'x', busy: true });
    expect(isBusyGrey(buttonNamed(m, 'Sign in'))).toBe(true);
  });
  it('calls back once, when the time main gave has passed, and not after it is cancelled', () => {
    vi.useFakeTimers();
    try {
      const onExpire = vi.fn();
      watchSignInExpiry(300_000, onExpire);
      vi.advanceTimersByTime(299_999);
      expect(onExpire).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(onExpire).toHaveBeenCalledTimes(1);
      const later = vi.fn();
      const cancel = watchSignInExpiry(1000, later);
      cancel();
      vi.advanceTimersByTime(5000);
      expect(later).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the account panel, plain layout (first-run setup)', () => {
  it('offers the same controls by role and name as Settings', () => {
    for (const markup of [panel({ signInStarted: true }), panel({ signInStarted: true, layout: 'plain' })]) {
      for (const name of ['Open the sign-in page again', 'Use code']) expect(buttonNamed(markup, name)).toBeDefined();
      expect(inputLabelled(markup, 'Paste code')).toBeDefined();
    }
  });
  it('keeps one live region and every signed-in control in the plain layout', () => {
    const m = panel({ layout: 'plain', status: signedIn('active') });
    expect([...m.matchAll(/role="status"/g)]).toHaveLength(1);
    expect(buttonNamed(m, 'Sign out')).toBeDefined();
    expect(buttonNamed(m, 'Use Howdunnit account for answers')).toBeDefined();
  });
});

describe('the plan and the billing in the account panel', () => {
  const withBilling = (status: AccountStatus, billing: unknown): AccountStatus =>
    ({ ...status, billing }) as AccountStatus;
  const yearly = { period: 'year', status: 'active', renewsAt: '2027-12-18T09:00:00.000Z', endsAt: null };

  it('a pending account is not called active and is offered Choose a plan, which asks for the plan step', () => {
    const m = panel({ status: signedIn('pending'), onChoosePlan: noop });
    expect(strip(m)).not.toMatch(/Account: Active/);
    expect(buttonNamed(m, 'Choose a plan')).toBeDefined();
    expect(buttonNamed(m, 'Manage billing')).toBeUndefined();
  });

  it('Choose a plan is drawn only where the caller can open the plan step, and never for an active or stopped account', () => {
    expect(buttonNamed(panel({ status: signedIn('pending') }), 'Choose a plan')).toBeUndefined();
    expect(buttonNamed(panel({ status: signedIn('active'), onChoosePlan: noop }), 'Choose a plan')).toBeUndefined();
    expect(buttonNamed(panel({ status: signedIn('stopped'), onChoosePlan: noop }), 'Choose a plan')).toBeUndefined();
  });

  it('a busy panel keeps focus on Choose a plan and Manage billing: they are aria-disabled, not disabled', () => {
    const pending = panel({ status: signedIn('pending'), onChoosePlan: noop, busy: true });
    expect(isBusyGrey(buttonNamed(pending, 'Choose a plan'))).toBe(true);
    const active = panel({ status: withBilling(signedIn('active'), yearly), onManageBilling: noop, busy: true });
    expect(isBusyGrey(buttonNamed(active, 'Manage billing'))).toBe(true);
  });

  it('an account with a plan and a subscription says when it renews and offers Manage billing', () => {
    const m = panel({ status: withBilling(signedIn('active'), yearly), onManageBilling: noop });
    expect(strip(m)).toContain('Renews on 18 December 2027');
    expect(buttonNamed(m, 'Manage billing')).toBeDefined();
    expect(buttonNamed(m, 'Choose a plan')).toBeUndefined();
  });

  it('a subscription set to end says when it ends, not when it renews', () => {
    const ending = { period: 'month', status: 'scheduled_cancel', renewsAt: null, endsAt: '2027-01-14T09:00:00.000Z' };
    const m = panel({ status: withBilling(signedIn('active'), ending), onManageBilling: noop });
    expect(strip(m)).toContain('Ends on 14 January 2027');
    expect(strip(m)).not.toContain('Renews on');
  });

  it('an account with a plan and no subscription has no renewal line and no Manage billing', () => {
    for (const billing of [null, undefined]) {
      const m = panel({ status: withBilling(signedIn('active'), billing), onManageBilling: noop });
      expect(strip(m)).not.toMatch(/Renews on|Ends on/);
      expect(buttonNamed(m, 'Manage billing')).toBeUndefined();
    }
  });

  it.each(['active', 'trialing', 'past_due', 'scheduled_cancel', 'paused'])(
    'a pending account whose subscription is %s is offered Manage billing, a line that names it, and no Choose a plan',
    (st) => {
      const m = panel({
        status: withBilling(signedIn('pending'), { period: 'month', status: st, renewsAt: null, endsAt: null }),
        onChoosePlan: noop,
        onManageBilling: noop,
      });
      expect(buttonNamed(m, 'Manage billing')).toBeDefined();
      expect(buttonNamed(m, 'Choose a plan')).toBeUndefined();
      expect(strip(m)).toContain('Use Manage billing');
    },
  );

  it('a subscription that has ended does not block Choose a plan, and Manage billing stays', () => {
    const m = panel({
      status: withBilling(signedIn('pending'), { period: 'month', status: 'canceled', renewsAt: null, endsAt: null }),
      onChoosePlan: noop,
      onManageBilling: noop,
    });
    expect(buttonNamed(m, 'Choose a plan')).toBeDefined();
    expect(buttonNamed(m, 'Manage billing')).toBeDefined();
  });

  it('the plan step stays open only while somebody is signed in, so a new sign-in never finds it open', () => {
    expect(planStepOpen(true, signedIn('pending'))).toBe(true);
    expect(planStepOpen(true, { signedIn: false })).toBe(false);
    expect(planStepOpen(true, null)).toBe(false);
    expect(planStepOpen(false, signedIn('pending'))).toBe(false);
  });

  it('the plan step, when open, is drawn in the panel', () => {
    const m = panel({
      status: signedIn('pending'),
      onChoosePlan: noop,
      planStep: React.createElement('div', { 'data-testid': 'plan-step' }),
    });
    expect(m).toContain('data-testid="plan-step"');
  });
});

describe('the plan meters in the account panel', () => {
  const meterCount = (m: string): number => (m.match(/role="meter"/g) ?? []).length;
  it('shows the five meters for an active funded account, and none for a pending or stopped one', () => {
    expect(meterCount(panel({ status: signedIn('active') }))).toBe(5);
    expect(meterCount(panel({ status: signedIn('pending') }))).toBe(0);
    expect(meterCount(panel({ status: signedIn('stopped') }))).toBe(0);
  });
});
