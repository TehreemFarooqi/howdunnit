import type { ServerAccountStatus } from './types';

/** What the plan still has room for this month. */
export interface PlanRoom {
  newPages: number;
  pageUpdates: number;
}

export type PlanCheck =
  | { kind: 'none' }
  | { kind: 'refused'; reason: 'account_pending' | 'account_stopped' }
  | { kind: 'room'; room: PlanRoom; projects: { limit: number } };

/** What the account service can be asked: only what the pre-check needs. */
export interface AccountReader {
  status(): Promise<ServerAccountStatus>;
}

/** Signed out, unreadable or unreachable is no check: the server decides. An unfunded or stopped account is refused before any work. */
export function planCheckOf(s: ServerAccountStatus): PlanCheck {
  if (!s.signedIn) return { kind: 'none' };
  if (s.unavailable !== undefined) {
    if (s.unavailable === 'account_pending') return { kind: 'refused', reason: 'account_pending' };
    if (s.unavailable === 'account_stopped') return { kind: 'refused', reason: 'account_stopped' };
    return { kind: 'none' };
  }
  if (s.status === 'pending') return { kind: 'refused', reason: 'account_pending' };
  if (s.status === 'stopped') return { kind: 'refused', reason: 'account_stopped' };
  if (s.limits === null) return { kind: 'none' };
  const left = (limit: number, used: number) => Math.max(0, limit - used);
  return {
    kind: 'room',
    room: {
      newPages: left(s.limits.newPages, s.used.newPages),
      pageUpdates: left(s.limits.pageUpdates, s.used.pageUpdates),
    },
    projects: { limit: s.limits.projects },
  };
}

/** The page work a project has: stale pages to update, topics that still need a first page, and whether the map may add more. */
export interface PageWork {
  updates: number;
  created: number;
  mapMayAdd: boolean;
  /** No guide is begun: what the project needs is not known yet. */
  noGuide: boolean;
}

/** A first guide has 8 to 16 pages as a rule, so fewer than these are not started unless fewer are missing. */
const NEW_PAGES_AT_LEAST = 8;

/** The room for new pages that writing `missing` of them needs. */
export const newPagesNeeded = (missing: number): number => Math.min(NEW_PAGES_AT_LEAST, missing);

/** The room for new pages a project's work needs before any of it is sent. */
export const newPagesFor = (work: PageWork): number =>
  work.noGuide ? NEW_PAGES_AT_LEAST : Math.max(1, newPagesNeeded(work.created));

/** What a project is refused with when the plan has less room for new pages than it needs. */
export const newPagesShort = (left: number, needed: number): string =>
  `Preparing this project needs room for ${needed} new project-note ${needed === 1 ? 'page' : 'pages'}, and your Howdunnit account has ${left} left this month. Nothing was started. New pages start again next month.`;

export type PageGate = 'new_pages_used' | 'page_updates_used' | null;

/** Refuse only when the project has page work and the plan has room for neither its updates nor its new pages. */
export function pageGateOf(room: PlanRoom, work: PageWork): PageGate {
  const newWork = work.created > 0 || work.mapMayAdd;
  if (work.updates === 0 && !newWork) return null;
  const canUpdate = work.updates > 0 && room.pageUpdates > 0;
  const canCreate = newWork && room.newPages >= newPagesFor(work);
  if (canUpdate || canCreate) return null;
  return newWork ? 'new_pages_used' : 'page_updates_used';
}

/** Keep jobs in queue order while the room of their kind lasts. A `free` job is never cut. */
export function fitJobs<T>(
  jobs: readonly T[],
  kindOf: (j: T) => 'new' | 'update' | 'free',
  room: PlanRoom,
): { kept: T[]; cut: T[] } {
  let news = room.newPages;
  let updates = room.pageUpdates;
  const kept: T[] = [];
  const cut: T[] = [];
  for (const j of jobs) {
    const k = kindOf(j);
    if (k === 'free') kept.push(j);
    else if (k === 'update' && updates > 0) {
      updates -= 1;
      kept.push(j);
    } else if (k === 'new' && news > 0) {
      news -= 1;
      kept.push(j);
    } else cut.push(j);
  }
  return { kept, cut };
}
