// A run is one preparation, catch-up, meeting or typed question of the account build: its number goes with every model
// request of it (llm/provider.ts), and one report at its end holds its outcome and sizes, in numbers and fixed words only.
// Nothing here holds up work, retries, or logs; the GitHub build has no run.

import { randomUUID } from 'node:crypto';
import { accountReasonOfCategory, type AccountReason } from '../../../shared/account-reasons';
import { PlanRefusedError } from '../../ipc/user-facing-error';
import { accountAvailable, FLAVOUR } from '../../../shared/flavour';
import { accountHost } from '../config/account-host';
import { noRedirectFetch } from '../llm/no-redirect-fetch';
import type { RunKind, RunTag } from '../llm/provider';
import { accountProjectNumber } from '../project/projects';
import { readAccountToken } from './account-token';

const SEND_TIMEOUT_MS = 5_000;

/** Why nothing was started: a run without the project's number would be refused by the server, or counted as no run. */
const NOT_SAVED =
  'Howdunnit could not save its settings file, so nothing was started. Check that the disk has room and no other program holds the file, then try again.';

/** Left out of the GitHub build's output with the constant they depend on. */
const PATHS = FLAVOUR === 'store' ? { run: '/app/run', remove: '/app/project/remove' } : null;

/** The codes that say a limit of the plan was met. */
const LIMITS: ReadonlySet<AccountReason> = new Set([
  'allowance_used',
  'answers_used',
  'typed_used',
  'project_work_used',
  'history_waits',
  'projects_used',
]);

export type RunOutcome = 'done' | 'stopped' | 'failed';

export interface AccountRun {
  readonly tag: RunTag;
  /** A failure met in the run, by its category: an account code is what the report names, a limit before any other. */
  refused(category: string | null | undefined): void;
  /** Sends the report, once. A size that is not known is left undefined and its name is not sent. */
  end(o: { outcome: RunOutcome; sizes?: Record<string, number | undefined> }): void;
}

export interface RunLogDeps {
  /** The project's number with the account, made on first use; null for a project that is not on the list. */
  project(id: string): string | null;
  post(path: string, body: unknown): Promise<unknown>;
  now(): number;
}

async function post(path: string, body: unknown): Promise<void> {
  const origin = accountHost();
  const token = readAccountToken(origin);
  if (!token) return;
  const res = await noRedirectFetch(`${origin}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': token },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  await res.body?.cancel();
}

const realDeps: RunLogDeps = {
  project: (id) => accountProjectNumber(id),
  post,
  now: Date.now,
};

const send = (deps: RunLogDeps, path: string, body: unknown): void => {
  try {
    void deps.post(path, body).catch(() => undefined);
  } catch {
    // Nothing on a failure.
  }
};

const wholeNumbers = (sizes: Record<string, number | undefined>): Record<string, number> =>
  Object.fromEntries(
    Object.entries(sizes).flatMap(([name, n]) =>
      n !== undefined && Number.isFinite(n) && n >= 0 ? [[name, Math.floor(n)]] : [],
    ),
  );

/**
 * A new run of this project, or null in the GitHub build, and for a project that is gone. Throws PlanRefusedError in
 * the account build when the project's number cannot be saved: the work does not start.
 */
export function startRun(kind: RunKind, projectId: string, deps: RunLogDeps = realDeps): AccountRun | null {
  if (!accountAvailable() || !PATHS) return null;
  let project: string | null;
  try {
    project = deps.project(projectId);
  } catch {
    throw new PlanRefusedError(NOT_SAVED);
  }
  if (project === null) return null;
  const tag: RunTag = { kind, id: randomUUID(), project };
  const startedAt = deps.now();
  let reason: AccountReason | null = null;
  let ended = false;
  return {
    tag,
    refused: (category) => {
      const met = accountReasonOfCategory(category);
      if (met && (reason === null || (!LIMITS.has(reason) && LIMITS.has(met)))) reason = met;
    },
    end: ({ outcome, sizes = {} }) => {
      if (ended) return;
      ended = true;
      send(deps, PATHS.run, {
        run: tag.id,
        kind,
        project: tag.project,
        outcome: reason !== null && LIMITS.has(reason) ? 'limit' : outcome,
        reason,
        seconds: Math.max(0, Math.round((deps.now() - startedAt) / 1000)),
        sizes: wholeNumbers(sizes),
      });
    },
  };
}

/** A project was removed in the app: the server frees its place. Not waited for, and nothing on a failure. */
export function freeProjectPlace(project: string, deps: RunLogDeps = realDeps): void {
  if (accountAvailable() && PATHS) send(deps, PATHS.remove, { project });
}
