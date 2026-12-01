// npm run setup: build howdunnit on this PC and install it for the current user.
//
// The installer is made here, from the cloned source, and run from here. Nothing is downloaded through a browser, so Windows
// gives the file no "downloaded from the internet" mark and SmartScreen has nothing to warn about. The result is the same
// installed app a downloaded installer would give: Start Menu entry, icon, and an uninstall entry in Windows Settings.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Why this PC cannot run the setup, or null when it can. */
export function hostProblem(platform, nodeVersion, arch) {
  if (platform !== 'win32') return 'howdunnit runs on Windows 10 and 11 only.';
  // The installer is packed for x64 only (the supported platform), whatever this PC's own architecture is.
  if (arch !== 'x64') return `howdunnit is built for 64-bit Intel and AMD PCs (x64); this PC reports ${arch}.`;
  // The app runs on the Node inside Electron 45, which is Node 24, so the build uses the same major. Development and CI
  // pin the exact version in .nvmrc; a user building from source needs that version or a later 24, the range package.json
  // `engines` names.
  const [major = 0, minor = 0, patch = 0] = nodeVersion.split('.').map(Number);
  if (major !== NODE_FLOOR[0] || minor < NODE_FLOOR[1] || (minor === NODE_FLOOR[1] && patch < NODE_FLOOR[2])) {
    return `Building howdunnit needs Node ${NODE_FLOOR.join('.')} or a later ${NODE_FLOOR[0]}; this is Node ${nodeVersion}.`;
  }
  return null;
}

/** The oldest Node the build accepts: the floor of package.json `engines`, which is the version in .nvmrc. */
export const NODE_FLOOR = /^>=(\d+)\.(\d+)\.(\d+)/
  .exec(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).engines.node)
  .slice(1)
  .map(Number);

/** Where electron-builder writes the installer: the `build` config of package.json says the folder and the file name. */
export function installerPath(version, build) {
  if (!build?.artifactName)
    throw new Error('package.json build.artifactName is missing, so setup cannot tell which installer was packed.');
  // electron-builder's own default output folder, used when the config names none.
  const output = build.directories?.output ?? 'dist';
  return join(output, build.artifactName.replaceAll('${version}', version).replaceAll('${ext}', 'exe'));
}

/** The commands, in order: build, pack the installer, run it silently (per user, no admin prompt). */
export function setupSteps(version, build) {
  return [
    { label: 'Building the app', command: 'npm', args: ['run', 'build'], shell: true },
    {
      label: 'Packing the installer',
      command: 'npx',
      args: ['electron-builder', '--win', 'nsis', '--x64', '--publish', 'never'],
      shell: true,
    },
    { label: 'Installing for your user', command: installerPath(version, build), args: ['/S'], shell: false },
  ];
}

/** The Start Menu shortcut the installer makes. */
export function startMenuShortcut(appData) {
  return join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'howdunnit.lnk');
}

function main() {
  const problem = hostProblem(process.platform, process.versions.node, process.arch);
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
  const { version, build } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const steps = setupSteps(version, build);
  steps.forEach((step, i) => {
    console.log(`\n[${i + 1}/${steps.length}] ${step.label}...`);
    const r = spawnSync(step.command, step.args, { cwd: root, stdio: 'inherit', shell: step.shell });
    if (r.status !== 0) {
      console.error(
        `\n${step.label} failed${r.error ? `: ${r.error.message}` : ` (exit code ${r.status})`}. Nothing else was changed.`,
      );
      process.exit(1);
    }
  });
  const shortcut = startMenuShortcut(process.env.APPDATA ?? '');
  if (process.env.APPDATA && existsSync(shortcut)) {
    // cmd's start opens the shortcut from this process, not through Explorer. A path holds no quote character on Windows,
    // so quoting it by hand is safe. ELECTRON_RUN_AS_NODE (set by some editor terminals) would make the app run as plain Node.
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    spawn('cmd.exe', ['/d', '/c', 'start', '""', `"${shortcut}"`], {
      detached: true,
      stdio: 'ignore',
      env,
      windowsVerbatimArguments: true,
    }).unref();
    console.log(`\nhowdunnit ${version} is installed and opening. Next time, open it from the Start Menu.`);
  } else {
    console.log(`\nhowdunnit ${version} is installed. Open it from the Start Menu.`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
