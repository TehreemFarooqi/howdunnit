// Types for check-licenses.mjs, which tests and electron.vite.config.ts import; keep in step with that file.
export interface LicenseRow {
  name: string;
  version: string;
  license: string;
  status: 'denied' | 'review';
}
export interface LicenseException {
  name: string;
  version: string;
  license: string;
  reason: string;
  approved: string;
}
export const ALLOWED: string[];
export function normalizeLicense(value: unknown): string | undefined;
export function evaluateLicense(expression: unknown, allowed?: string[]): 'allowed' | 'denied' | 'review';
export function isAllowed(expression: unknown, allowed?: string[]): boolean;
export function checkLock(
  lock: { packages?: Record<string, { version?: string; license?: unknown; dev?: boolean; link?: boolean }> },
  options?: { allowed?: string[]; exceptions?: LicenseException[] },
): { failures: LicenseRow[]; warnings: LicenseRow[]; unusedExceptions: LicenseException[] };
