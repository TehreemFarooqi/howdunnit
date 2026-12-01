// Types for copy-grammars.mjs, which tests and electron.vite.config.ts import; keep in step with that file.
export const GRAMMAR_IDS: string[];
export function copyGrammars(dest?: string): string[];
export function copyGrammarsPlugin(dest?: string): { name: string; writeBundle: () => void };
