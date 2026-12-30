import type { Server } from 'node:http';

export const PORT: number;
export const NEXT: string;
export const NEXT_ZIP: string;
export function versionAt(app: string): string;
export function serve(zip: string, requests: { line: string; agent: string }[]): Promise<Server>;
export function forgetKey(): void;
export function clearUpdateCaches(): void;
export function evidence(): void;
