export type SandboxOffReason = 'no-sandbox-flag' | 'disable-sandbox-env';

/** Shown when a packaged Linux app would start with Chromium's sandbox off. */
export const SANDBOX_OFF_FIX =
  'On Ubuntu or Debian, install the .deb package. Or start Howdunnit without --no-sandbox and ELECTRON_DISABLE_SANDBOX.';

/**
 * Why a packaged Linux app must not continue, or null when this launch may start.
 * Dev and end-to-end runs are unpackaged, so they are not refused.
 * `noSandboxSwitch` is `app.commandLine.hasSwitch('no-sandbox')`: Chromium treats `-no-sandbox`,
 * `--no-sandbox` and `--no-sandbox=<value>` as that switch. Electron also appends it when
 * `ELECTRON_DISABLE_SANDBOX` is present, including an empty value, so the variable is named first.
 */
export function sandboxOffReason(input: {
  platform: string;
  packaged: boolean;
  noSandboxSwitch: boolean;
  env: NodeJS.ProcessEnv;
}): SandboxOffReason | null {
  if (input.platform !== 'linux' || !input.packaged) return null;
  if (
    Object.prototype.hasOwnProperty.call(input.env, 'ELECTRON_DISABLE_SANDBOX') &&
    input.env.ELECTRON_DISABLE_SANDBOX !== undefined
  )
    return 'disable-sandbox-env';
  if (input.noSandboxSwitch) return 'no-sandbox-flag';
  return null;
}

/**
 * Logs the reason, shows it after the app is ready, and exits 1 when the sandbox would be off.
 * Returns true as soon as the launch is refused, before the dialog, so startup does not open a window.
 */
export function enforceSandbox(input: {
  platform: string;
  packaged: boolean;
  noSandboxSwitch: boolean;
  env: NodeJS.ProcessEnv;
  whenReady: () => Promise<void>;
  log: (line: string) => void;
  showError: (title: string, message: string) => void;
  exit: (code: number) => void;
}): boolean {
  const reason = sandboxOffReason(input);
  if (!reason) return false;
  void input
    .whenReady()
    .then(() => {
      input.log(`[startup] sandbox-off (${reason})`);
      input.log(SANDBOX_OFF_FIX);
      input.showError('Howdunnit', SANDBOX_OFF_FIX);
      input.exit(1);
    })
    .catch((err: unknown) => {
      const detail = err instanceof Error ? err.message : String(err);
      input.log(detail);
      input.exit(1);
    });
  return true;
}
