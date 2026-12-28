/**
 * Chromium's switches with which the program that starts the app could drive its windows (the two debugging ones) or name a
 * program to run in place of, or around, one of the app's processes (the others).
 */
const REFUSED_SWITCHES = [
  'remote-debugging-port',
  'remote-debugging-pipe',
  'renderer-cmd-prefix',
  'utility-cmd-prefix',
  'gpu-launcher',
  'browser-subprocess-path',
  'zygote-cmd-prefix',
];

/**
 * A packaged app started with one of them writes one line and exits 1, with no window and no dialog. Returns true then, so
 * startup starts nothing. An unpackaged run and a test copy (src/shared/test-copy.ts) are not refused.
 * `hasSwitch` is `app.commandLine.hasSwitch`, which reads the command line as Chromium does.
 */
export function enforceSwitches(input: {
  packaged: boolean;
  testCopy: boolean;
  hasSwitch: (name: string) => boolean;
  log: (line: string) => void;
  exit: (code: number) => void;
}): boolean {
  if (!input.packaged || input.testCopy) return false;
  const found = REFUSED_SWITCHES.find((name) => input.hasSwitch(name));
  if (!found) return false;
  input.log(`[startup] Howdunnit does not start with --${found}.`);
  input.exit(1);
  return true;
}
