import { readFileSync } from 'node:fs';

export interface AppConfig {
  /** The Azure region the service runs in. */
  region: string;
  /** The ISO currency code every invoice is written in. */
  currency: string;
  /** The day of the month the invoice run starts on. */
  invoiceDay: number;
  /** How many times a failed payment event is retried before we give up. */
  webhookMaxAttempts: number;
  /** The Logic App that failure alerts are sent to. */
  alertLogicApp: string;
}

/** Reads the settings text and checks every field, so a typo in config/app.json stops the service at start instead of in the middle of a run. */
export function parseConfig(text: string): AppConfig {
  const raw = JSON.parse(text) as Record<string, unknown>;
  const str = (name: string): string => {
    const v = raw[name];
    if (typeof v !== 'string' || v === '') throw new Error('config: "' + name + '" must be a non-empty string');
    return v;
  };
  const int = (name: string, min: number, max: number): number => {
    const v = raw[name];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
      throw new Error('config: "' + name + '" must be a whole number from ' + min + ' to ' + max);
    }
    return v;
  };
  return {
    region: str('region'),
    currency: str('currency'),
    invoiceDay: int('invoiceDay', 1, 28),
    webhookMaxAttempts: int('webhookMaxAttempts', 1, 20),
    alertLogicApp: str('alertLogicApp'),
  };
}

export function loadConfig(path = 'config/app.json'): AppConfig {
  return parseConfig(readFileSync(path, 'utf8'));
}
