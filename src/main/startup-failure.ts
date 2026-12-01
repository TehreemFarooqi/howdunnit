/**
 * What happens when the app's startup throws: the error's name goes to the log (never its text, which can hold
 * paths) and the app quits, so no windowless process is left running.
 */
export function onStartupFailure(
  err: unknown,
  quit: () => void,
  log: (line: string) => void = (l) => console.error(l),
): void {
  log(`[startup] failed: ${err instanceof Error ? err.name : typeof err}`);
  quit();
}
