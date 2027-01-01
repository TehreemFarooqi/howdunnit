import { dayOf } from '../../../shared/account-reasons';
import type { AccountStatus } from '../../../shared/types';

type Readable = Extract<AccountStatus, { email: string }>;

export interface Meter {
  key: 'meetingMinutes' | 'typedQuestions' | 'projects';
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

/** The three meters of an active account, or none while it has no plan. */
export function metersOf(s: Readable): Meter[] {
  const { limits, used } = s;
  if (s.status !== 'active' || limits === null) return [];
  return [
    {
      key: 'meetingMinutes',
      label: 'Meeting time',
      now: used.meetingMinutes,
      max: limits.meetingMinutes,
      text: `${minutesText(used.meetingMinutes)} of ${minutesText(limits.meetingMinutes)}`,
      fill: fillOf(used.meetingMinutes, limits.meetingMinutes),
    },
    {
      key: 'typedQuestions',
      label: 'Typed questions',
      now: used.typedQuestions,
      max: limits.typedQuestions,
      text: `${used.typedQuestions} of ${limits.typedQuestions}`,
      fill: fillOf(used.typedQuestions, limits.typedQuestions),
    },
    {
      key: 'projects',
      label: 'Projects',
      now: used.projects,
      max: limits.projects,
      text: `${used.projects} of ${limits.projects}`,
      fill: fillOf(used.projects, limits.projects),
    },
  ];
}

/** One line for each thing with no meter that is used up. */
export const usedUpLines = (s: Readable): string[] => [
  ...(s.projectWorkUsed ? ['Project preparation is used up.'] : []),
  ...(s.answersUsedUp ? ['Answers are used up.'] : []),
];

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

/** The day the next month starts, in UTC, as the server states it. */
export function resetOf(iso: string): { iso: string; label: string } {
  return { iso, label: dayOf(iso) };
}
