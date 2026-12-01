// Types for setup.mjs, which tests and electron.vite.config.ts import; keep in step with that file.
export interface SetupStep {
  label: string;
  command: string;
  args: string[];
  shell: boolean;
}
/** The parts of the electron-builder config in package.json that name the installer file. */
export interface BuilderConfig {
  directories?: { output?: string };
  artifactName?: string;
}
export const NODE_FLOOR: readonly [number, number, number];
export function hostProblem(platform: string, nodeVersion: string, arch: string): string | null;
export function installerPath(version: string, build: BuilderConfig): string;
export function setupSteps(version: string, build: BuilderConfig): SetupStep[];
export function startMenuShortcut(appData: string): string;
