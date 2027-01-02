import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkFuses, checkPackage, parseArgs, readArchOption } from '../../scripts/check-package.mjs';
import { macAccountConfig } from '../../scripts/store-package.mjs';
import pkg from '../../package.json';
import { fromRoot } from '../helpers/paths';
import { tempDir } from '../helpers/temp';

// The fuse wire as Electron stores it: a sentinel, the wire version, its length, then one character a fuse
// ('0' off, '1' on, 'r' removed). The order is FuseV1Options in @electron/fuses.
const SENTINEL = 'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX';
const GOOD_FUSES = '00101101';

function fuseWire(states = GOOD_FUSES, version = 1, length = states.length): Buffer {
  return Buffer.concat([Buffer.from(SENTINEL), Buffer.from([version, length]), Buffer.from(states)]);
}

function programOf(dir: string, platform: 'win32' | 'linux' | 'darwin'): string {
  if (platform === 'win32') return join(dir, `${pkg.build.productName}.exe`);
  if (platform === 'linux') return join(dir, pkg.name);
  return join(dir, 'Frameworks', 'Electron Framework.framework', 'Electron Framework');
}

function writeProgram(dir: string, platform: 'win32' | 'linux' | 'darwin', ...parts: Buffer[]): void {
  const file = programOf(dir, platform);
  mkdirSync(dirname(file), { recursive: true });
  const wires = parts.length > 0 ? parts : [fuseWire()];
  writeFileSync(file, Buffer.concat([Buffer.from('MZ program bytes'), ...wires, Buffer.from('more bytes')]));
}

/** An unpacked app with everything in it that should be. */
function goodApp(): string {
  const dir = tempDir('check-package-');
  const runtime = join(
    dir,
    'resources',
    'app.asar.unpacked',
    'node_modules',
    'onnxruntime-node',
    'bin',
    'napi-v6',
    'win32',
    'x64',
  );
  mkdirSync(runtime, { recursive: true });
  for (const f of ['onnxruntime.dll', 'onnxruntime_binding.node']) writeFileSync(join(runtime, f), 'x');
  mkdirSync(join(dir, 'resources', 'models', 'model'), { recursive: true });
  writeFileSync(join(dir, 'resources', 'models', 'model', 'model.onnx'), 'x');
  writeFileSync(join(dir, 'resources', 'LICENSE.txt'), 'MIT');
  writeProgram(dir, 'win32');
  return dir;
}
const runtimeOf = (dir: string): string =>
  join(dir, 'resources', 'app.asar.unpacked', 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6', 'win32', 'x64');

/**
 * An unpacked app in the folder electron-builder writes for `arch`
 * (`win-unpacked` for x64, `win-arm64-unpacked` for arm64).
 */
function unpackedApp(arch: 'x64' | 'arm64', runtimeFiles = ['onnxruntime.dll', 'onnxruntime_binding.node']): string {
  const dir = join(tempDir('check-package-'), arch === 'arm64' ? 'win-arm64-unpacked' : 'win-unpacked');
  const runtime = join(
    dir,
    'resources',
    'app.asar.unpacked',
    'node_modules',
    'onnxruntime-node',
    'bin',
    'napi-v6',
    'win32',
    arch,
  );
  mkdirSync(runtime, { recursive: true });
  for (const f of runtimeFiles) writeFileSync(join(runtime, f), 'x');
  mkdirSync(join(dir, 'resources', 'models', 'model'), { recursive: true });
  writeFileSync(join(dir, 'resources', 'models', 'model', 'model.onnx'), 'x');
  writeFileSync(join(dir, 'resources', 'LICENSE.txt'), 'MIT');
  writeProgram(dir, 'win32');
  return dir;
}

/** An unpacked app whose own folder name does not say which Windows arch it is. */
function customApp(arch: 'x64' | 'arm64'): string {
  const dir = tempDir('check-package-custom-');
  const runtime = join(
    dir,
    'resources',
    'app.asar.unpacked',
    'node_modules',
    'onnxruntime-node',
    'bin',
    'napi-v6',
    'win32',
    arch,
  );
  mkdirSync(runtime, { recursive: true });
  for (const f of ['onnxruntime.dll', 'onnxruntime_binding.node']) writeFileSync(join(runtime, f), 'x');
  mkdirSync(join(dir, 'resources', 'models', 'model'), { recursive: true });
  writeFileSync(join(dir, 'resources', 'models', 'model', 'model.onnx'), 'x');
  writeFileSync(join(dir, 'resources', 'LICENSE.txt'), 'MIT');
  writeProgram(dir, 'win32');
  return dir;
}

/** A tiny asar whose header lists `paths`. The body is empty; the check only reads the header. */
function asarListing(paths: string[]): Buffer {
  const files: Record<string, unknown> = {};
  for (const path of paths) {
    const parts = path.split('/');
    let node = files;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (i === parts.length - 1) node[part] = { size: 1, offset: '0' };
      else {
        const next = ((node[part] as { files?: Record<string, unknown> } | undefined)?.files ?? {}) as Record<
          string,
          unknown
        >;
        node[part] = { files: next };
        node = next;
      }
    }
  }
  const bytes = Buffer.from(JSON.stringify({ files }), 'utf8');
  const aligned = bytes.length + 4 + ((4 - ((bytes.length + 4) % 4)) % 4);
  const headerPickle = Buffer.alloc(4 + aligned);
  headerPickle.writeUInt32LE(aligned, 0);
  headerPickle.writeInt32LE(bytes.length, 4);
  bytes.copy(headerPickle, 8);
  const sizePickle = Buffer.alloc(8);
  sizePickle.writeUInt32LE(4, 0);
  sizePickle.writeUInt32LE(headerPickle.length, 4);
  return Buffer.concat([sizePickle, headerPickle]);
}

describe('checkPackage', () => {
  it('accepts an app with the model, the licence and the runtime', () => {
    expect(checkPackage(goodApp())).toEqual([]);
  });

  it('names repository files packed into app.asar', () => {
    const dir = goodApp();
    writeFileSync(join(dir, 'resources', 'app.asar'), asarListing(['src/main/index.ts', 'out/main/index.js']));
    expect(checkPackage(dir).join('\n')).toMatch(/app\.asar contains src\//);
  });

  it('refuses anything of the ONNX package outside the archive but its binaries', () => {
    const dir = goodApp();
    const dist = join(dir, 'resources', 'app.asar.unpacked', 'node_modules', 'onnxruntime-node', 'dist');
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, 'index.js'), 'x');
    const problems = checkPackage(dir);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/onnxruntime-node\/dist /);
  });

  it('names a missing model folder, licence and runtime', () => {
    const dir = tempDir('check-package-empty-');
    mkdirSync(join(dir, 'resources'), { recursive: true });
    const problems = checkPackage(dir);
    expect(problems).toHaveLength(4);
    expect(problems.join('\n')).toMatch(/models/);
    expect(problems.join('\n')).toMatch(/LICENSE\.txt/);
    expect(problems.join('\n')).toMatch(/onnxruntime\.dll/);
    expect(problems.join('\n')).toMatch(/onnxruntime_binding\.node/);
  });

  it('refuses the DirectML files, which are not open source', () => {
    const dir = goodApp();
    for (const f of ['DirectML.dll', 'dxcompiler.dll', 'dxil.dll']) writeFileSync(join(runtimeOf(dir), f), 'x');
    const problems = checkPackage(dir);
    expect(problems).toHaveLength(3);
    for (const f of ['DirectML.dll', 'dxcompiler.dll', 'dxil.dll']) expect(problems.join('\n')).toContain(f);
  });

  it('refuses a runtime folder for another platform', () => {
    const dir = goodApp();
    const bin = join(runtimeOf(dir), '..', '..');
    mkdirSync(join(bin, 'darwin', 'arm64'), { recursive: true });
    mkdirSync(join(bin, 'linux', 'x64'), { recursive: true });
    const problems = checkPackage(dir);
    expect(problems.some((p) => /darwin/.test(p))).toBe(true);
    expect(problems.some((p) => /linux/.test(p))).toBe(true);
  });

  it('accepts an arm64 app with the model, the licence and the arm64 runtime', () => {
    expect(checkPackage(unpackedApp('arm64'))).toEqual([]);
  });

  it('names the arm64 runtime when that unpacked folder is missing it', () => {
    const problems = checkPackage(unpackedApp('arm64', [])).join('\n');
    expect(problems).toMatch(/win32\/arm64\/onnxruntime\.dll/);
    expect(problems).toMatch(/win32\/arm64\/onnxruntime_binding\.node/);
  });

  it('refuses the DirectML files under the arm64 runtime, which are not open source', () => {
    const dir = unpackedApp('arm64');
    const runtime = join(
      dir,
      'resources',
      'app.asar.unpacked',
      'node_modules',
      'onnxruntime-node',
      'bin',
      'napi-v6',
      'win32',
      'arm64',
    );
    for (const f of ['DirectML.dll', 'dxcompiler.dll', 'dxil.dll']) writeFileSync(join(runtime, f), 'x');
    const problems = checkPackage(dir);
    expect(problems).toHaveLength(3);
    for (const f of ['DirectML.dll', 'dxcompiler.dll', 'dxil.dll']) expect(problems.join('\n')).toContain(f);
  });

  it('refuses the other Windows architecture runtime in an arm64 package', () => {
    const dir = unpackedApp('arm64');
    const other = join(
      dir,
      'resources',
      'app.asar.unpacked',
      'node_modules',
      'onnxruntime-node',
      'bin',
      'napi-v6',
      'win32',
      'x64',
    );
    mkdirSync(other, { recursive: true });
    // Both runtime files, so a checker that only requires win32/x64 stays quiet. The failure is the other-arch folder.
    for (const f of ['onnxruntime.dll', 'onnxruntime_binding.node']) writeFileSync(join(other, f), 'x');
    expect(checkPackage(dir).join('\n')).toMatch(/win32\/x64/);
  });

  it('refuses the arm64 runtime in an x64 package', () => {
    const dir = unpackedApp('x64');
    const other = join(
      dir,
      'resources',
      'app.asar.unpacked',
      'node_modules',
      'onnxruntime-node',
      'bin',
      'napi-v6',
      'win32',
      'arm64',
    );
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 'onnxruntime.dll'), 'x');
    expect(checkPackage(dir).join('\n')).toMatch(/win32\/arm64/);
  });

  it('accepts an arm64 tree in a folder of any name when --arch=arm64 is passed', () => {
    expect(checkPackage(customApp('arm64'), 'arm64')).toEqual([]);
  });

  it('infers arm64 from the only win32 folder when the directory name does not say', () => {
    expect(checkPackage(customApp('arm64'))).toEqual([]);
  });

  it('asks for --arch when a folder of any name holds both Windows runtimes', () => {
    const dir = customApp('arm64');
    const other = join(
      dir,
      'resources',
      'app.asar.unpacked',
      'node_modules',
      'onnxruntime-node',
      'bin',
      'napi-v6',
      'win32',
      'x64',
    );
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 'onnxruntime.dll'), 'x');
    expect(checkPackage(dir).join('\n')).toMatch(/--arch/);
  });

  it('reads --arch=x64 and --arch=arm64 and refuses any other value', () => {
    expect(readArchOption(['release/win-unpacked', '--arch=arm64'])).toBe('arm64');
    expect(readArchOption(['--arch=x64'])).toBe('x64');
    expect(readArchOption(['release/win-unpacked'])).toBeUndefined();
    expect(() => readArchOption(['--arch=ia32'])).toThrow(/ia32/);
  });
});

describe('parseArgs', () => {
  const message = (argv: string[]): string => {
    try {
      parseArgs(argv);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    return '';
  };

  it('reads a folder and no arch when no flag is given', () => {
    expect(parseArgs(['release/win-unpacked'])).toEqual({ folder: 'release/win-unpacked', arch: undefined });
  });

  it('reads --arch with the folder in either position', () => {
    expect(parseArgs(['release/win-arm64-unpacked', '--arch=arm64'])).toEqual({
      folder: 'release/win-arm64-unpacked',
      arch: 'arm64',
    });
    expect(parseArgs(['--arch=x64', 'release/win-unpacked'])).toEqual({ folder: 'release/win-unpacked', arch: 'x64' });
    expect(parseArgs(['--arch=arm64'])).toEqual({ folder: undefined, arch: 'arm64' });
  });

  it('refuses a flag other than --arch=, naming it and giving a usage line', () => {
    const typo = message(['release/win-unpacked', '--arh=arm64']);
    expect(typo).toContain('--arh=arm64');
    expect(typo).toMatch(/Usage:/);
    expect(typo).toMatch(/--arch=/);
    // A valid --arch= does not excuse a second, unknown flag.
    expect(message(['--arch=arm64', '--arh=x64'])).toContain('--arh=x64');

    const help = message(['--help']);
    expect(help.split('\n')[0]).toContain('--help');
    expect(help).toMatch(/Usage:/);

    // `--arch` without a value is not the accepted flag.
    const bare = message(['--arch']);
    expect(bare.split('\n')[0]).toContain('--arch');
    expect(bare.split('\n')[0]).not.toContain('--arch=');
    expect(bare).toMatch(/Usage:/);
  });

  it('still refuses a bad --arch value, a repeated --arch and a second folder', () => {
    const badValue = message(['--arch=ia32']);
    expect(badValue).toContain('ia32');
    expect(badValue).not.toMatch(/Usage:/);
    expect(message(['--arch=x64', '--arch=arm64'])).toMatch(/more than once/);
    expect(message(['release/win-unpacked', 'other'])).toMatch(/one unpacked folder/);
  });
});

describe('check-package command line', () => {
  const script = fromRoot('scripts/check-package.mjs');
  const run = (args: string[]): { status: number; stderr: string } => {
    try {
      execFileSync(process.execPath, [script, ...args], { encoding: 'utf8', stdio: 'pipe' });
      return { status: 0, stderr: '' };
    } catch (error) {
      const failed = error as { status?: number; stderr?: string };
      return { status: failed.status ?? 1, stderr: failed.stderr ?? '' };
    }
  };

  it('checks a folder, and honours --arch=', () => {
    expect(run([unpackedApp('x64')]).status).toBe(0);
    const arm = customApp('arm64');
    expect(run([arm, '--arch=arm64']).status).toBe(0);
    // The flag chooses the runtime. Ignoring it would accept this folder, which holds arm64 only.
    const overridden = run([arm, '--arch=x64']);
    expect(overridden.status).toBe(1);
    expect(overridden.stderr).toMatch(/win32\/x64/);
  });

  it('refuses an unknown flag, prints a usage line and exits non-zero', () => {
    // A good x64 package: ignoring --arh= would report success and take the arch from the folder name.
    const result = run([unpackedApp('x64'), '--arh=arm64']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('--arh=arm64');
    expect(result.stderr).toMatch(/Usage:/);
    expect(result.stderr).toMatch(/--arch=/);
  });
});

describe('checkFuses', () => {
  const SWITCHES = [
    'RunAsNode',
    'EnableNodeCliInspectArguments',
    'EnableEmbeddedAsarIntegrityValidation',
    'OnlyLoadAppFromAsar',
  ] as const;

  it.each(['win32', 'linux', 'darwin'] as const)('accepts a %s program with the switches as they should be', (os) => {
    const dir = tempDir('check-fuses-');
    writeProgram(dir, os);
    expect(checkFuses(dir, os)).toEqual([]);
  });

  it.each([
    ['RunAsNode', '10101101'],
    ['EnableNodeCliInspectArguments', '00111101'],
    ['EnableEmbeddedAsarIntegrityValidation', '00100101'],
    ['OnlyLoadAppFromAsar', '00101001'],
    ['RunAsNode', 'r0101101'],
  ])('names %s when it is not as it should be (%s)', (name, states) => {
    const dir = tempDir('check-fuses-');
    writeProgram(dir, 'win32', fuseWire(states));
    const problems = checkFuses(dir, 'win32');
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(name);
  });

  it('names every switch of a program that none was set on', () => {
    const dir = tempDir('check-fuses-');
    writeProgram(dir, 'win32', fuseWire('10110001'));
    const problems = checkFuses(dir, 'win32');
    expect(problems).toHaveLength(SWITCHES.length);
    for (const name of SWITCHES) expect(problems.join('\n')).toContain(name);
  });

  it.each([
    ['second', [fuseWire(), fuseWire('10101101')]],
    ['first', [fuseWire('10101101'), fuseWire()]],
  ])('checks every wire of a universal binary: the %s one is wrong', (_which, [one, two]) => {
    const dir = tempDir('check-fuses-');
    writeProgram(dir, 'darwin', one!, Buffer.alloc(64), two!);
    expect(checkFuses(dir, 'darwin').join('\n')).toContain('RunAsNode');
  });

  it('refuses a missing program', () => {
    const problems = checkFuses(tempDir('check-fuses-'), 'win32');
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`${pkg.build.productName}.exe`);
  });

  it.each([
    ['no fuse wire', Buffer.from('nothing here')],
    ['a wire cut short', fuseWire('001', 1, 8)],
    ['a wire too short for the switches', fuseWire('0010')],
    ['a wire of an unknown version', fuseWire(GOOD_FUSES, 2)],
    ['a sentinel at the very end', Buffer.from(SENTINEL)],
  ])('refuses %s', (_what, bytes) => {
    const dir = tempDir('check-fuses-');
    writeFileSync(programOf(dir, 'win32'), bytes);
    expect(checkFuses(dir, 'win32').length).toBeGreaterThan(0);
  });

  it('requires the NODE_OPTIONS switch off in the paid app only', () => {
    const dir = tempDir('check-fuses-');
    writeProgram(dir, 'darwin', fuseWire(GOOD_FUSES));
    expect(checkFuses(dir, 'darwin')).toEqual([]);
    const problems = checkFuses(dir, 'darwin', { paid: true });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('EnableNodeOptionsEnvironmentVariable');
    writeProgram(dir, 'darwin', fuseWire('00001101'));
    expect(checkFuses(dir, 'darwin', { paid: true })).toEqual([]);
  });

  it('refuses the test copy of the paid app, whose inspector fuse is on', () => {
    const { electronFuses } = macAccountConfig(pkg.build, pkg, { testCopy: true });
    const wire = [
      'runAsNode',
      'enableCookieEncryption',
      'enableNodeOptionsEnvironmentVariable',
      'enableNodeCliInspectArguments',
      'enableEmbeddedAsarIntegrityValidation',
      'onlyLoadAppFromAsar',
    ].map((name) => (electronFuses[name] ? '1' : '0'));
    const dir = tempDir('check-fuses-');
    writeProgram(dir, 'darwin', fuseWire(wire.join('')));
    const problems = checkFuses(dir, 'darwin', { paid: true });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('EnableNodeCliInspectArguments');
  });

  it('reads --paid from the command line', () => {
    expect(parseArgs(['--paid', 'app'])).toEqual({ folder: 'app', arch: undefined, paid: true });
    expect(parseArgs(['app'])).not.toHaveProperty('paid');
  });

  it('makes the command line exit 1 and name the switch', () => {
    const dir = unpackedApp('x64');
    writeProgram(dir, 'win32', fuseWire('10101101'));
    let failed: { status?: number; stderr?: string } = {};
    try {
      execFileSync(process.execPath, [fromRoot('scripts/check-package.mjs'), dir], { encoding: 'utf8', stdio: 'pipe' });
    } catch (error) {
      failed = error as typeof failed;
    }
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('RunAsNode');
  });
});

/** An unpacked app whose runtime folder is `platform`/`arch`, named the way electron-builder names that tree. */
function platformApp(platform: 'linux' | 'darwin', arch: 'x64' | 'arm64', runtimeFiles: string[]): string {
  const folder = platform === 'linux' ? (arch === 'arm64' ? 'linux-arm64-unpacked' : 'linux-unpacked') : `mac-${arch}`;
  const rootName = platform === 'darwin' ? 'Resources' : 'resources';
  const dir = join(tempDir('check-package-'), folder);
  const runtime = join(
    dir,
    rootName,
    'app.asar.unpacked',
    'node_modules',
    'onnxruntime-node',
    'bin',
    'napi-v6',
    platform,
    arch,
  );
  mkdirSync(runtime, { recursive: true });
  for (const file of runtimeFiles) writeFileSync(join(runtime, file), 'x');
  mkdirSync(join(dir, rootName, 'models', 'model'), { recursive: true });
  writeFileSync(join(dir, rootName, 'models', 'model', 'model.onnx'), 'x');
  writeFileSync(join(dir, rootName, 'LICENSE.txt'), 'MIT');
  writeProgram(dir, platform);
  return dir;
}

function linuxAmxGuard(dir: string): string {
  const folder = join(dir, 'resources', 'app.asar.unpacked', 'out', 'native', 'linux-x64');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'deny-amx.node'), 'x');
  return dir;
}

const LINUX_RUNTIME = ['libonnxruntime.so.1', 'onnxruntime_binding.node'];
const DARWIN_RUNTIME = ['libonnxruntime.dylib', 'onnxruntime_binding.node'];

describe('check-package on linux and darwin', () => {
  const script = fromRoot('scripts/check-package.mjs');
  const run = (args: string[]): { status: number; stderr: string } => {
    try {
      execFileSync(process.execPath, [script, ...args], { encoding: 'utf8', stdio: 'pipe' });
      return { status: 0, stderr: '' };
    } catch (error) {
      const failed = error as { status?: number; stderr?: string };
      return { status: failed.status ?? 1, stderr: failed.stderr ?? '' };
    }
  };

  it('reads --platform=', () => {
    expect(parseArgs(['--platform=linux', 'release/linux-unpacked'])).toEqual({
      folder: 'release/linux-unpacked',
      arch: undefined,
      platform: 'linux',
    });
    expect(parseArgs(['--platform=win32'])).toEqual({ folder: undefined, arch: undefined, platform: 'win32' });
  });

  it('does not require an unpacked linux-x64 AMX guard', () => {
    const dir = platformApp('linux', 'x64', LINUX_RUNTIME);
    const result = run(['--platform=linux', dir]);
    expect(result.stderr).not.toMatch(/deny-amx/);
    expect(result.status).toBe(0);
    expect(run(['--platform=linux', '--arch=arm64', platformApp('linux', 'arm64', LINUX_RUNTIME)]).status).toBe(0);
  });

  it('accepts a linux x64 package and names a missing libonnxruntime.so', () => {
    expect(run(['--platform=linux', linuxAmxGuard(platformApp('linux', 'x64', LINUX_RUNTIME))]).status).toBe(0);
    const missing = run(['--platform=linux', platformApp('linux', 'x64', ['onnxruntime_binding.node'])]);
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toMatch(/libonnxruntime\.so/);
  });

  it('names a missing linux binding', () => {
    const missing = run(['--platform=linux', platformApp('linux', 'x64', ['libonnxruntime.so.1'])]);
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toMatch(/onnxruntime_binding\.node/);
  });

  it('rejects another operating system and the other Linux arch', () => {
    const withWin = platformApp('linux', 'x64', LINUX_RUNTIME);
    const win = join(
      withWin,
      'resources',
      'app.asar.unpacked',
      'node_modules',
      'onnxruntime-node',
      'bin',
      'napi-v6',
      'win32',
      'x64',
    );
    mkdirSync(win, { recursive: true });
    writeFileSync(join(win, 'onnxruntime.dll'), 'x');
    const foreign = run(['--platform=linux', withWin]);
    expect(foreign.status).not.toBe(0);
    expect(foreign.stderr).toMatch(/win32/);

    const withArm = platformApp('linux', 'x64', LINUX_RUNTIME);
    const arm = join(
      withArm,
      'resources',
      'app.asar.unpacked',
      'node_modules',
      'onnxruntime-node',
      'bin',
      'napi-v6',
      'linux',
      'arm64',
    );
    mkdirSync(arm, { recursive: true });
    writeFileSync(join(arm, 'libonnxruntime.so.1'), 'x');
    const otherArch = run(['--platform=linux', withArm]);
    expect(otherArch.status).not.toBe(0);
    expect(otherArch.stderr).toMatch(/linux\/arm64/);
  });

  it('reads a Mac bundle Resources folder, not a lowercase resources folder', () => {
    const dir = join(tempDir('check-package-mac-resources-'), 'Contents');
    const runtime = join(
      dir,
      'Resources',
      'app.asar.unpacked',
      'node_modules',
      'onnxruntime-node',
      'bin',
      'napi-v6',
      'darwin',
      'arm64',
    );
    mkdirSync(runtime, { recursive: true });
    for (const file of DARWIN_RUNTIME) writeFileSync(join(runtime, file), 'x');
    mkdirSync(join(dir, 'Resources', 'models', 'model'), { recursive: true });
    writeFileSync(join(dir, 'Resources', 'models', 'model', 'model.onnx'), 'x');
    writeFileSync(join(dir, 'Resources', 'LICENSE.txt'), 'MIT');
    writeProgram(dir, 'darwin');
    const result = run(['--platform=darwin', '--arch=arm64', dir]);
    expect(result.status).toBe(0);
  });

  it('names a missing darwin arm64 binding and library', () => {
    const missing = run(['--platform=darwin', '--arch=arm64', platformApp('darwin', 'arm64', [])]);
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toMatch(/darwin\/arm64\/onnxruntime_binding\.node/);
    expect(missing.stderr).toMatch(/libonnxruntime\.dylib/);
  });

  it('accepts a darwin arm64 package and rejects one that also holds win32', () => {
    expect(run(['--platform=darwin', platformApp('darwin', 'arm64', DARWIN_RUNTIME)]).status).toBe(0);
    const dir = platformApp('darwin', 'arm64', DARWIN_RUNTIME);
    const win = join(
      dir,
      'Resources',
      'app.asar.unpacked',
      'node_modules',
      'onnxruntime-node',
      'bin',
      'napi-v6',
      'win32',
      'arm64',
    );
    mkdirSync(win, { recursive: true });
    writeFileSync(join(win, 'onnxruntime.dll'), 'x');
    const result = run(['--platform=darwin', dir]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/win32/);
  });

  it('rejects darwin/x64 on its own and beside darwin/arm64', () => {
    const onlyX64 = run(['--platform=darwin', platformApp('darwin', 'x64', DARWIN_RUNTIME)]);
    expect(onlyX64.status).not.toBe(0);
    expect(onlyX64.stderr).toMatch(/darwin\/x64/);

    const both = platformApp('darwin', 'arm64', DARWIN_RUNTIME);
    const x64 = join(
      both,
      'Resources',
      'app.asar.unpacked',
      'node_modules',
      'onnxruntime-node',
      'bin',
      'napi-v6',
      'darwin',
      'x64',
    );
    mkdirSync(x64, { recursive: true });
    writeFileSync(join(x64, 'libonnxruntime.dylib'), 'x');
    const result = run(['--platform=darwin', both]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/darwin\/x64/);
  });

  it('gives --platform=win32 the same result as a Windows package', () => {
    expect(run(['--platform=win32', unpackedApp('x64')]).status).toBe(0);
    const missing = run(['--platform=win32', unpackedApp('x64', [])]);
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toMatch(/onnxruntime\.dll/);
  });

  it('reads linux from a linux-unpacked folder when --platform is omitted', () => {
    expect(run([linuxAmxGuard(platformApp('linux', 'x64', LINUX_RUNTIME))]).status).toBe(0);
  });

  it('still rejects a linux runtime inside a win-unpacked folder', () => {
    const dir = unpackedApp('x64');
    const linux = join(
      dir,
      'resources',
      'app.asar.unpacked',
      'node_modules',
      'onnxruntime-node',
      'bin',
      'napi-v6',
      'linux',
      'x64',
    );
    mkdirSync(linux, { recursive: true });
    writeFileSync(join(linux, 'libonnxruntime.so.1'), 'x');
    const result = run([dir]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/linux/);
  });

  it('refuses an unknown platform with the usage text and a non-zero status', () => {
    const result = run(['--platform=freebsd', unpackedApp('x64')]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/Usage:/);
    expect(result.stderr).toMatch(/freebsd/);
  });
});

/** A tiny asar whose header lists `paths`. The bytes match Electron's pickle header. */
function writeAsar(dir: string, paths: string[]): void {
  const root: { files: Record<string, unknown> } = { files: {} };
  for (const path of paths) {
    const parts = path.split('/');
    let node = root;
    for (let i = 0; i < parts.length; i++) {
      const name = parts[i] ?? '';
      const files = node.files;
      if (i === parts.length - 1) files[name] = { size: 1, offset: '0' };
      else {
        const next = files[name];
        if (next == null || typeof next !== 'object' || !('files' in next)) files[name] = { files: {} };
        node = files[name] as { files: Record<string, unknown> };
      }
    }
  }
  const body = Buffer.from(JSON.stringify(root), 'utf8');
  const payload = 4 + body.length + ((4 - (body.length % 4)) % 4);
  const header = Buffer.alloc(4 + payload);
  header.writeUInt32LE(payload, 0);
  header.writeInt32LE(body.length, 4);
  body.copy(header, 8);
  const size = Buffer.alloc(8);
  size.writeUInt32LE(4, 0);
  size.writeUInt32LE(header.length, 4);
  writeFileSync(join(dir, 'resources', 'app.asar'), Buffer.concat([size, header]));
}

describe('app.asar contents', () => {
  it('accepts an archive that holds only the built app', () => {
    const dir = goodApp();
    writeAsar(dir, ['package.json', 'out/main/index.js']);
    expect(checkPackage(dir)).toEqual([]);
  });

  it('names source, tests, scripts, test-only build output, env files and a packed resources copy', () => {
    const leaked = [
      'src/main/index.ts',
      'tests/scripts/check-package.test.ts',
      'scripts/check-package.mjs',
      'out/main/testing/install.js',
      '.env',
      '.env.local',
      '.env.example',
      'resources/models/model.onnx',
    ];
    for (const path of leaked) {
      const dir = goodApp();
      writeAsar(dir, ['out/main/index.js', path]);
      const problems = checkPackage(dir).join('\n');
      expect(problems, path).toMatch(/app\.asar/);
      expect(problems, path).toContain(path);
    }
  });

  it('names an archive whose header cannot be read', () => {
    const dir = goodApp();
    writeFileSync(join(dir, 'resources', 'app.asar'), Buffer.from('not an asar'));
    expect(checkPackage(dir).join('\n')).toMatch(/app\.asar/);
  });
});
