/** The number of days in a month. `month` counts from 1. */
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function isBusinessDay(year: number, month: number, day: number): boolean {
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return weekday !== 0 && weekday !== 6;
}

/** Monday to Friday days in a month. */
export function businessDaysInMonth(year: number, month: number): number {
  let n = 0;
  for (let d = 1; d <= daysInMonth(year, month); d++) if (isBusinessDay(year, month, d)) n++;
  return n;
}

/** Monday to Friday days from `start` to the end of its month, `start` included. */
export function businessDaysFrom(start: Date): number {
  const year = start.getUTCFullYear();
  const month = start.getUTCMonth() + 1;
  let n = 0;
  for (let d = start.getUTCDate(); d <= daysInMonth(year, month); d++) if (isBusinessDay(year, month, d)) n++;
  return n;
}
