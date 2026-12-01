/** The number of days in a month. `month` counts from 1. */
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Calendar days from `start` to the end of its month, `start` included. Weekends count. */
export function daysFrom(start: Date): number {
  return daysInMonth(start.getUTCFullYear(), start.getUTCMonth() + 1) - start.getUTCDate() + 1;
}
