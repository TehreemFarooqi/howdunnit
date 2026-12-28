export type Launch = { code: number | null; stderr: string };
/** Why a launch with the switch was not a refusal, or null when it was one. `code` is null when the app was stopped. */
export function refusalProblem(launch: Launch): string | null;
/** Runs `program` with the switch, and stops it when it is still running after `waitMs`. */
export function launchWithSwitch(program: string, args?: readonly string[], waitMs?: number): Promise<Launch>;
