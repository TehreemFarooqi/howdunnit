import { daysFrom, daysInMonth } from './calendar.ts';

export interface InvoiceLine {
  description: string;
  amountCents: number;
}

export interface Invoice {
  customerId: string;
  currency: string;
  lines: InvoiceLine[];
  totalCents: number;
}

/**
 * What a customer who starts mid-month owes for that first month: the monthly price times the share of the month that is left.
 * The share is counted in calendar days, weekends included, because the service runs every day of the month.
 */
export function prorate(monthlyCents: number, start: Date): number {
  const total = daysInMonth(start.getUTCFullYear(), start.getUTCMonth() + 1);
  const left = daysFrom(start);
  return Math.round((monthlyCents * left) / total);
}

export function buildInvoice(customerId: string, currency: string, lines: InvoiceLine[]): Invoice {
  const totalCents = lines.reduce((sum, line) => sum + line.amountCents, 0);
  return { customerId, currency, lines, totalCents };
}
