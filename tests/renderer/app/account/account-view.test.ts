import { describe, expect, it } from 'vitest';
import type { AccountStatus } from '../../../../src/shared/types';
import {
  ACCOUNT_BANNERS,
  accountView,
  homeBody,
  isAccountFailure,
  latestOnly,
  type AccountBlock,
} from '../../../../src/renderer/app/account/account-view';

const readable = (status: 'pending' | 'active' | 'stopped'): AccountStatus => ({
  signedIn: true,
  email: 'a@b.c',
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
const active: AccountStatus = readable('active');
const view = (status: AccountStatus | null, over: Partial<{ available: boolean; provider: string }> = {}) =>
  accountView({ available: true, provider: 'howdunnit', status, ...over });

describe('accountView', () => {
  it('is off outside the Store build and when answers use another provider', () => {
    expect(view(active, { available: false })).toBe('off');
    expect(view({ signedIn: false }, { provider: 'anthropic' })).toBe('off');
  });
  it('waits for the first read', () => {
    expect(view(null)).toBe('loading');
  });
  it('is signed out for no session, whatever the cause', () => {
    expect(view({ signedIn: false })).toBe('signed-out');
    expect(view({ signedIn: true, unavailable: 'not_signed_in' })).toBe('signed-out');
  });
  it('is ok for an active or pending account', () => {
    expect(view(active)).toBe('ok');
    expect(view(readable('pending'))).toBe('ok');
    expect(view({ signedIn: true, unavailable: 'account_pending' })).toBe('ok');
  });
  it('is stopped when the account is, whether the state or the refusal says so', () => {
    expect(view(readable('stopped'))).toBe('stopped');
    expect(view({ signedIn: true, unavailable: 'account_stopped' })).toBe('stopped');
  });
  it('is paused for a service pause and unreachable for anything else it could not read', () => {
    expect(view({ signedIn: true, unavailable: 'hosted_paused' })).toBe('paused');
    expect(view({ signedIn: true, unavailable: 'unreadable' })).toBe('unreachable');
    expect(view({ signedIn: true, unavailable: 'rate_limited' })).toBe('unreachable');
  });
});

describe('isAccountFailure', () => {
  it('is red only for a service that cannot be reached; signed out, stopped and paused are where things stand', () => {
    expect(isAccountFailure('unreachable')).toBe(true);
    for (const b of ['signed-out', 'stopped', 'paused'] as const) expect(isAccountFailure(b)).toBe(false);
  });
});

describe('latestOnly', () => {
  it('lets only the newest read apply, whatever order the reads come back in', () => {
    const l = latestOnly();
    const first = l.next();
    const second = l.next();
    expect(l.isLatest(first)).toBe(false);
    expect(l.isLatest(second)).toBe(true);
  });
});

describe('homeBody', () => {
  it('shows the welcome page for no projects while signed out, and the empty home otherwise', () => {
    expect(homeBody(0, 'signed-out')).toBe('welcome');
    for (const v of ['off', 'loading', 'ok', 'stopped', 'paused', 'unreachable'] as const)
      expect(homeBody(0, v)).toBe('empty');
  });
  it('draws the empty home, never nothing, while the account read is out', () => {
    expect(homeBody(0, 'loading')).toBe('empty');
  });
  it('keeps the list when there are projects, in every state', () => {
    for (const v of ['off', 'loading', 'ok', 'signed-out', 'stopped', 'paused', 'unreachable'] as const)
      expect(homeBody(2, v)).toBe('list');
  });
});

describe('ACCOUNT_BANNERS', () => {
  it('offers a way forward for every state, and only controls that exist', () => {
    const blocks: AccountBlock[] = ['signed-out', 'stopped', 'paused', 'unreachable'];
    for (const b of blocks) expect(ACCOUNT_BANNERS[b].actions.length).toBeGreaterThan(0);
    expect(ACCOUNT_BANNERS['signed-out'].actions).toEqual(['sign-in', 'own-keys']);
    expect(ACCOUNT_BANNERS.stopped.actions).toEqual(['own-keys', 'sign-out']);
    expect(ACCOUNT_BANNERS.paused.actions).toEqual(['retry']);
    expect(ACCOUNT_BANNERS.unreachable.actions).toEqual(['retry']);
  });
});
