// Types for build-icon.mjs, which tests and electron.vite.config.ts import; keep in step with that file.
export function icoFromPngs(pngs: { size: number; data: Buffer }[]): Buffer;
export function tileFileName(name: string, scale: number): string;
