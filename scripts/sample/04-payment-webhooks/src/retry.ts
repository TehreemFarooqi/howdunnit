const BASE_SECONDS = 30;
const CAP_SECONDS = 3600;

/** How long to wait before the next try of a failed payment: 30 seconds, then double each time, never more than an hour. `attempt` counts from 1. */
export function delaySeconds(attempt: number): number {
  return Math.min(BASE_SECONDS * 2 ** (attempt - 1), CAP_SECONDS);
}

/** True when the payment has been tried as many times as the settings allow and should not be tried again. */
export function shouldGiveUp(attempt: number, maxAttempts: number): boolean {
  return attempt >= maxAttempts;
}
