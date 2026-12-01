import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hostProblem, setupSteps, startMenuShortcut } from '../../scripts/setup.mjs';
import pkg from '../../package.json';

describe('npm run setup', () => {
  it('refuses a host that is not Windows or a Node outside the engines range, naming the Node it found', () => {
    expect(hostProblem('linux', '24.22.1', 'x64')).toMatch(/Windows/);
    expect(hostProblem('darwin', '24.22.1', 'x64')).toMatch(/Windows/);
    for (const old of ['20.19.0', '22.17.1', '24.0.0', '24.11.0', '24.22.0'])
      expect(hostProblem('win32', old, 'x64'), old).toContain(old);
    expect(hostProblem('win32', '25.0.0', 'x64')).toMatch(/25\.0\.0/);
    for (const ok of ['24.22.1', '24.22.2', '24.23.0', '24.99.9'])
      expect(hostProblem('win32', ok, 'x64'), ok).toBeNull();
  });

  it('refuses a PC that is not x64, naming the architecture it found, because the installer is made for x64 only', () => {
    expect(hostProblem('win32', '24.22.1', 'arm64')).toMatch(/arm64/);
    expect(hostProblem('win32', '24.22.1', 'ia32')).toMatch(/ia32/);
    expect(hostProblem('win32', '24.22.1', undefined as unknown as string)).not.toBeNull();
  });

  it('builds, packs the installer on this PC, then runs that installer silently, in that order', () => {
    const steps = setupSteps('9.8.7', pkg.build);
    expect(steps.map((s) => [s.command, ...s.args].join(' '))).toEqual([
      'npm run build',
      'npx electron-builder --win nsis --x64 --publish never',
      `${join('release', 'howdunnit-Setup-9.8.7.exe')} /S`,
    ]);
    // npm and npx are .cmd files on Windows and need a shell; the installer is run directly.
    expect(steps.map((s) => s.shell)).toEqual([true, true, false]);
  });

  it('takes the installer path from the builder config, so a packaging rename cannot leave setup looking for a missing file', () => {
    const installer = (build: object) => setupSteps('1.2.3', build)[2].command;
    expect(installer({ directories: { output: 'out-dir' }, artifactName: 'app_${version}_setup.${ext}' })).toBe(
      join('out-dir', 'app_1.2.3_setup.exe'),
    );
    // electron-builder writes to dist when the config names no output folder.
    expect(installer({ artifactName: 'a-${version}.${ext}' })).toBe(join('dist', 'a-1.2.3.exe'));
    expect(() => installer({ directories: { output: 'release' } })).toThrow(/artifactName/);
  });

  it('opens the app through the Start Menu shortcut the installer makes', () => {
    expect(startMenuShortcut('C:\\Users\\a\\AppData\\Roaming')).toBe(
      join(
        'C:\\Users\\a\\AppData\\Roaming',
        'Microsoft',
        'Windows',
        'Start Menu',
        'Programs',
        `${pkg.build.productName}.lnk`,
      ),
    );
  });
});
