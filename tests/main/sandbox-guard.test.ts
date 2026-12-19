import { describe, expect, it, vi } from 'vitest';
import { enforceSandbox, SANDBOX_OFF_FIX, sandboxOffReason, type SandboxOffReason } from '../../src/main/sandbox-guard';

const base = {
  platform: 'linux',
  packaged: true,
  noSandboxSwitch: false,
  env: {} as NodeJS.ProcessEnv,
};

describe('sandboxOffReason', () => {
  it('is off only for a packaged Linux app', () => {
    expect(sandboxOffReason({ ...base, platform: 'win32', noSandboxSwitch: true })).toBeNull();
    expect(sandboxOffReason({ ...base, platform: 'darwin', noSandboxSwitch: true })).toBeNull();
    expect(sandboxOffReason({ ...base, packaged: false, noSandboxSwitch: true })).toBeNull();
    expect(sandboxOffReason({ ...base, packaged: false, env: { ELECTRON_DISABLE_SANDBOX: '1' } })).toBeNull();
  });

  it('names the flag and the environment variable, and ignores a different sandbox switch', () => {
    // app.commandLine.hasSwitch('no-sandbox') is true for -no-sandbox, --no-sandbox and --no-sandbox=<value>.
    expect(sandboxOffReason({ ...base, noSandboxSwitch: true })).toBe('no-sandbox-flag');
    expect(sandboxOffReason({ ...base, noSandboxSwitch: false })).toBeNull();
    expect(sandboxOffReason({ ...base, env: { ELECTRON_DISABLE_SANDBOX: '1' } })).toBe('disable-sandbox-env');
    expect(sandboxOffReason({ ...base, env: { ELECTRON_DISABLE_SANDBOX: '0' } })).toBe('disable-sandbox-env');
    expect(sandboxOffReason({ ...base, env: { ELECTRON_DISABLE_SANDBOX: '' } })).toBe('disable-sandbox-env');
    expect(sandboxOffReason({ ...base, env: { ELECTRON_DISABLE_SANDBOX: undefined } })).toBeNull();
    expect(sandboxOffReason({ ...base, noSandboxSwitch: true })).toBe('no-sandbox-flag');
    expect(sandboxOffReason(base)).toBeNull();
  });
});

describe('enforceSandbox', () => {
  async function run(
    over: {
      platform?: string;
      packaged?: boolean;
      noSandboxSwitch?: boolean;
      env?: NodeJS.ProcessEnv;
    } = {},
  ): Promise<{ stderr: string; shown: string[]; code: number | null }> {
    const lines: string[] = [];
    const shown: string[] = [];
    let code: number | null = null;
    enforceSandbox({
      ...base,
      ...over,
      whenReady: () => Promise.resolve(),
      log: (line) => lines.push(line),
      showError: (title, message) => shown.push(`${title}\n${message}`),
      exit: (status) => {
        code = status;
      },
    });
    await Promise.resolve();
    return { stderr: lines.join('\n'), shown, code };
  }

  it.each([
    ['no-sandbox-flag', { noSandboxSwitch: true }],
    ['disable-sandbox-env', { env: { ELECTRON_DISABLE_SANDBOX: '1' } }],
  ] as const)(
    'refuses %s: logs the reason, shows a dialog without the internal code, and exits 1',
    async (reason: SandboxOffReason, over) => {
      const result = await run(over);
      expect(result.stderr).toContain(`[startup] sandbox-off (${reason})`);
      expect(result.stderr.split('\n').filter((line) => line.length > 0).length).toBeGreaterThan(1);
      expect(result.shown).toHaveLength(1);
      const dialogText = result.shown[0]!;
      expect(dialogText).not.toContain('sandbox-off');
      expect(dialogText).not.toContain(reason);
      expect(dialogText).toContain(SANDBOX_OFF_FIX); // the same remedy the log gives
      expect(result.code).toBe(1);
    },
  );

  it('shows the dialog only after the app is ready', async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const shown: string[] = [];
    let code: number | null = null;
    const refused = enforceSandbox({
      ...base,
      noSandboxSwitch: true,
      whenReady: () => gate,
      log: () => undefined,
      showError: (title, message) => shown.push(`${title}\n${message}`),
      exit: (status) => {
        code = status;
      },
    });
    expect(refused).toBe(true);
    expect(shown).toEqual([]);
    expect(code).toBeNull();
    open();
    await gate;
    await Promise.resolve();
    expect(shown).toHaveLength(1);
    expect(code).toBe(1);
  });

  it('exits 1 when the app never becomes ready', async () => {
    const lines: string[] = [];
    let code: number | null = null;
    enforceSandbox({
      ...base,
      noSandboxSwitch: true,
      whenReady: () => Promise.reject(new Error('ready failed')),
      log: (line) => lines.push(line),
      showError: () => undefined,
      exit: (status) => {
        code = status;
      },
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(code).toBe(1);
    expect(lines.join('\n')).toMatch(/ready failed/);
  });

  it('does nothing when the sandbox is on', () => {
    const exit = vi.fn();
    const showError = vi.fn();
    enforceSandbox({ ...base, whenReady: () => Promise.resolve(), log: () => undefined, showError, exit });
    expect(exit).not.toHaveBeenCalled();
    expect(showError).not.toHaveBeenCalled();
  });
});
