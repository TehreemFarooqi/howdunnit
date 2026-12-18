import type { AccountStatus } from '../../../shared/types';

type Readable = Extract<AccountStatus, { email: string }>;

export interface Meter {
  key: 'meetingMinutes' | 'typedQuestions' | 'newPages' | 'pageUpdates' | 'projects';
  label: string;
  now: number;
  max: number;
  text: string;
  /** 0 to 100 for the drawn bar; the value text and aria-valuenow keep the real number. */
  fill: number;
}

export function minutesText(total: number): string {
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

const fillOf = (now: number, max: number): number => (max <= 0 ? 0 : Math.min(100, Math.round((now / max) * 100)));

/** The five meters of an active account, or none while it has no plan. */
export function metersOf(s: Readable): Meter[] {
  const { limits, used } = s;
  if (s.status !== 'active' || limits === null) return [];
  const count = (key: Meter['key'], label: string, now: number, max: number): Meter => ({
    key,
    label,
    now,
    max,
    text: `${now} of ${max}`,
    fill: fillOf(now, max),
  });
  return [
    {
      key: 'meetingMinutes',
      label: 'Meeting time',
      now: used.meetingMinutes,
      max: limits.meetingMinutes,
      text: `${minutesText(used.meetingMinutes)} of ${minutesText(limits.meetingMinutes)}`,
      fill: fillOf(used.meetingMinutes, limits.meetingMinutes),
    },
    count('typedQuestions', 'Typed questions', used.typedQuestions, limits.typedQuestions),
    count('newPages', 'New pages', used.newPages, limits.newPages),
    count('pageUpdates', 'Page updates', used.pageUpdates, limits.pageUpdates),
    count('projects', 'Projects', s.projectsConnected, limits.projects),
  ];
}

/** When the subscription renews or ends, as a line label and a date: an end date wins, and an account with neither has no line. */
export function billingLineOf(
  b: Extract<AccountStatus, { email: string }>['billing'],
): { label: 'Renews on' | 'Ends on'; iso: string; date: string } | null {
  if (!b) return null;
  const label = b.endsAt ? 'Ends on' : 'Renews on';
  const iso = b.endsAt ?? b.renewsAt;
  if (!iso) return null;
  const date = new Date(iso).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return { label, iso, date };
}

/** The day the counts start again, in UTC, as the server states it. */
export function resetOf(iso: string): { iso: string; label: string } {
  return { iso, label: new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' }) };
}
