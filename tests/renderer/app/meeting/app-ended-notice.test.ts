import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MeetingEndedNotice } from '../../../../src/renderer/app/home/Home';
import { startMeetingFromCard } from '../../../../src/renderer/app/home/project-card';
import {
  endedReducer,
  INITIAL_ENDED,
  noticeAfterAgree,
  type EndedState,
} from '../../../../src/renderer/app/meeting/ended-notice';
import { initialView, viewReducer } from '../../../../src/renderer/app/view-state';

const MESSAGE = 'The speech service disconnected, so the meeting ended.';
const arrive = (s: EndedState, message: string): EndedState => endedReducer(s, { type: 'event', message });

describe('the ended notice held by the page', () => {
  it('an end with no message shows nothing, keeps a notice already there, and is not counted', () => {
    expect(endedReducer(INITIAL_ENDED, { type: 'event', message: null })).toBe(INITIAL_ENDED);
    const held = arrive(INITIAL_ENDED, MESSAGE);
    expect(endedReducer(held, { type: 'event', message: null })).toBe(held);
  });

  it('starts with nothing and counts the events', () => {
    const one = arrive(INITIAL_ENDED, MESSAGE);
    expect(one).toEqual({ notice: { message: MESSAGE, n: 1 }, count: 1, announced: false });
    expect(arrive(one, 'Another.')).toEqual({ notice: { message: 'Another.', n: 2 }, count: 2, announced: false });
  });

  it('Dismiss clears the notice and keeps the count', () => {
    const s = endedReducer(arrive(INITIAL_ENDED, MESSAGE), { type: 'dismiss' });
    expect(s).toEqual({ notice: null, count: 1, announced: false });
  });

  it('is announced once: shown marks it, a new event announces again, nothing to mark without a notice', () => {
    const shown = endedReducer(arrive(INITIAL_ENDED, MESSAGE), { type: 'shown' });
    expect(shown.announced).toBe(true);
    expect(endedReducer(shown, { type: 'shown' })).toBe(shown);
    expect(arrive(shown, 'Another.').announced).toBe(false);
    expect(endedReducer(INITIAL_ENDED, { type: 'shown' })).toBe(INITIAL_ENDED);
  });

  it('a start clears only a notice that was there when Start was pressed', () => {
    const before = arrive(INITIAL_ENDED, MESSAGE);
    expect(endedReducer(before, { type: 'agreed', nAtPress: before.count }).notice).toBeNull();
    expect(noticeAfterAgree(null, 1)).toBeNull();
  });

  it('the event first, then the reply: the new notice stays', () => {
    const pressed = arrive(INITIAL_ENDED, 'old').count;
    let s = arrive(arrive(INITIAL_ENDED, 'old'), 'new');
    s = endedReducer(s, { type: 'agreed', nAtPress: pressed });
    expect(s.notice).toEqual({ message: 'new', n: 2 });
  });

  it('the reply first, then the event: the old one is cleared and the new one shows', () => {
    const base = arrive(INITIAL_ENDED, 'old');
    let s = endedReducer(base, { type: 'agreed', nAtPress: base.count });
    expect(s.notice).toBeNull();
    s = arrive(s, 'new');
    expect(s.notice).toEqual({ message: 'new', n: 2 });
  });
});

describe('the notice markup', () => {
  const html = (alert: boolean): string =>
    renderToStaticMarkup(
      React.createElement(MeetingEndedNotice, { message: MESSAGE, onDismiss: () => undefined, alert }),
    );
  it('is an alert on the first render that shows it, with Dismiss outside the alert', () => {
    const h = html(true);
    expect(h).toMatch(
      /<p[^>]*role="alert"[^>]*>[\s\S]*The speech service disconnected, so the meeting ended\.[\s\S]*<\/p>/,
    );
    expect(h.match(/role="alert"/g)).toHaveLength(1);
    const alertEnd = h.indexOf('</p>');
    expect(h.indexOf('data-testid="meeting-ended-dismiss"')).toBeGreaterThan(alertEnd);
    expect(h).toContain('data-testid="meeting-ended"');
  });
  it('is plain text afterwards', () => {
    const h = html(false);
    expect(h).not.toContain('role=');
    expect(h).toContain(MESSAGE);
    expect(h).toContain('data-testid="meeting-ended-dismiss"');
  });
});

describe('Start meeting on a card', () => {
  it('asks to open the meeting view with the project id and name and nothing else', () => {
    const open = vi.fn();
    startMeetingFromCard({ id: 'abc123', name: 'payments-api' }, open);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith('abc123', 'payments-api');
    expect(open.mock.calls[0]).toHaveLength(2);
  });

  it('the view state opens the meeting view and holds the name and the id', () => {
    const s = viewReducer(initialView(true), { type: 'start-meeting', project: 'payments-api', projectId: 'abc123' });
    expect(s.view).toBe('meeting');
    expect(s.meetingProject).toBe('payments-api');
    expect(s.meetingProjectId).toBe('abc123');
  });
});

describe('a late reply of the agree call', () => {
  it('moves to Home only while the meeting screen is the current view', () => {
    const onMeeting = viewReducer(initialView(true), { type: 'start-meeting', project: 'p', projectId: 'p1' });
    expect(viewReducer(onMeeting, { type: 'meeting-agreed' }).view).toBe('home');
    const away = viewReducer(onMeeting, { type: 'go', view: 'home' });
    expect(viewReducer(away, { type: 'meeting-agreed' })).toBe(away);
    const settings = viewReducer(onMeeting, { type: 'toggle-settings' });
    expect(viewReducer(settings, { type: 'meeting-agreed' })).toBe(settings);
    const ask = viewReducer(onMeeting, { type: 'go', view: 'ask' });
    expect(viewReducer(ask, { type: 'meeting-agreed' })).toBe(ask);
  });
});
