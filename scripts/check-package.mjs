// Checks an unpacked app from electron-builder: what must be in the package, what must not, and how the
// program's fuses (Electron's build-time switches) are set.
// Windows: release/win-unpacked (x64) and release/win-arm64-unpacked.
// Linux: release/linux-unpacked (x64) and release/linux-arm64-unpacked.
// macOS: release/mac/howdunnit.app/Contents (arm64, mac.defaultArch). Point it at the folder that contains Resources/.
// Usage: node scripts/check-package.mjs [<unpacked app folder>] [--platform=win32|darwin|linux] [--arch=x64|arm64]
//        [--paid]   the paid app, which also ignores NODE_OPTIONS
import { Buffer } from 'node:buffer';
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { asarLeakProblems, listAsarEntries } from './mac-package.mjs';

function bundleRoot(platform) {
  return platform === 'darwin' ? 'Resources' : 'resources';
}

const ONNX_TAIL = join('app.asar.unpacked', 'node_modules', 'onnxruntime-node');

function onnxDir(platform) {
  return join(bundleRoot(platform), ONNX_TAIL);
}

function runtimeRoot(platform) {
  return join(onnxDir(platform), 'bin', 'napi-v6');
}
// Not open source, or for another platform: left out of the package.
const FORBIDDEN_FILES = ['DirectML.dll', 'dxcompiler.dll', 'dxil.dll'];
const PLATFORMS = ['win32', 'darwin', 'linux'];
const ARCHS = ['x64', 'arm64'];
const USAGE =
  'Usage: node scripts/check-package.mjs [<unpacked app folder>] [--platform=win32|darwin|linux] [--arch=x64|arm64] [--paid]';

/** The `--arch=` value on the command line, or undefined when the flag was omitted. */
export function readArchOption(argv) {
  let arch;
  for (const arg of argv) {
    if (!arg.startsWith('--arch=')) continue;
    if (arch !== undefined) throw new Error('--arch was given more than once.');
    arch = arg.slice('--arch='.length);
  }
  if (arch !== undefined && arch !== 'x64' && arch !== 'arm64')
    throw new Error(`--arch must be x64 or arm64; got ${arch}.`);
  return arch;
}

/** The `--platform=` value on the command line, or undefined when the flag was omitted. */
export function readPlatformOption(argv) {
  let platform;
  for (const arg of argv) {
    if (!arg.startsWith('--platform=')) continue;
    if (platform !== undefined) throw new Error('--platform was given more than once.');
    platform = arg.slice('--platform='.length);
  }
  if (platform !== undefined && !PLATFORMS.includes(platform))
    throw new Error(`--platform must be win32, darwin or linux; got ${platform}.\n${USAGE}`);
  return platform;
}

/** The folder, `--arch=`, `--platform=` and `--paid` on the command line. Any other `--` flag is refused.
 *  `platform` and `paid` are omitted from the result when the flag was omitted. */
export function parseArgs(argv) {
  for (const arg of argv) {
    if (arg.startsWith('--') && arg !== '--paid' && !arg.startsWith('--arch=') && !arg.startsWith('--platform='))
      throw new Error(`Unknown flag ${arg}.\n${USAGE}`);
  }
  const arch = readArchOption(argv);
  const platform = readPlatformOption(argv);
  const positional = argv.filter((arg) => !arg.startsWith('--'));
  if (positional.length > 1) throw new Error('check-package takes one unpacked folder.');
  const parsed = { folder: positional[0], arch };
  if (platform !== undefined) parsed.platform = platform;
  if (argv.includes('--paid')) parsed.paid = true;
  return parsed;
}

function posix(rel) {
  return rel.split(sep).join('/');
}

/** The platform named by the unpacked folder, or by the only ONNX operating-system folder inside it.
 *  An empty tree stays Windows, which is what the release workflow packs when it passes no flag. */
function inferPlatform(dir) {
  const name = basename(dir);
  if (name === 'win-unpacked' || name === 'win-arm64-unpacked') return 'win32';
  if (name === 'linux-unpacked' || name === 'linux-arm64-unpacked') return 'linux';
  if (name === 'mac' || name === 'mac-arm64' || name === 'mac-x64') return 'darwin';
  const present = PLATFORMS.filter((osName) => existsSync(join(dir, runtimeRoot(osName), osName)));
  if (present.length === 1) return present[0];
  if (present.length === 0) return 'win32';
  return null;
}

// electron-builder names the x64 tree `win-unpacked` and the arm64 tree `win-arm64-unpacked`.
// `--arch=` overrides that. A folder with neither name is the one Windows arch it actually holds,
// or x64 when it holds neither (the shape of an empty fixture).
function windowsArch(dir, override) {
  if (override != null) return override;
  const name = basename(dir);
  if (name === 'win-arm64-unpacked') return 'arm64';
  if (name === 'win-unpacked') return 'x64';
  const present = ARCHS.filter((candidate) => existsSync(join(dir, runtimeRoot('win32'), 'win32', candidate)));
  if (present.length === 1) return present[0];
  if (present.length > 1) return null;
  return 'x64';
}

function linuxArch(dir, override) {
  if (override != null) return override;
  const name = basename(dir);
  if (name === 'linux-arm64-unpacked') return 'arm64';
  if (name === 'linux-unpacked') return 'x64';
  const present = ARCHS.filter((candidate) => existsSync(join(dir, runtimeRoot('linux'), 'linux', candidate)));
  if (present.length === 1) return present[0];
  if (present.length > 1) return null;
  return 'x64';
}

/** True when `rel` is exactly `.../<osName>/<archName>`. */
function isArchFolder(rel, osName, archName) {
  const parts = rel.split(sep);
  const at = parts.indexOf(osName);
  return at !== -1 && parts[at + 1] === archName && parts.length === at + 2;
}

/** Every file and folder under `dir`, as paths relative to it. */
function walk(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    return [
      { rel: path.slice(base.length + 1), name: e.name, folder: e.isDirectory() },
      ...(e.isDirectory() ? walk(path, base) : []),
    ];
  });
}

function hasRuntimeFile(dir, predicate) {
  if (!existsSync(dir)) return false;
  return readdirSync(dir).some((name) => predicate(name));
}

function missing(runtime, file) {
  return `${posix(join(runtime, file))} is missing: the ONNX runtime is not unpacked from the archive`;
}

/** What is wrong with the unpacked app in `dir`: an empty list when it is as it should be.
 *  `arch` is the `--arch=` override (`x64` or `arm64`); omit it to infer the arch.
 *  `platform` is `win32`, `darwin` or `linux`; omit it to check a Windows package. */
export function checkPackage(dir, arch, platform) {
  const osName = platform ?? 'win32';
  const problems = [];
  const rootName = bundleRoot(osName);
  const models = join(dir, rootName, 'models');
  if (!existsSync(models) || readdirSync(models).length === 0)
    problems.push(`${rootName}/models is missing or empty: the embedding model is not in the package`);
  if (!existsSync(join(dir, rootName, 'LICENSE.txt')))
    problems.push(`${rootName}/LICENSE.txt is missing: the project's licence is not in the package`);

  const resolved = osName === 'linux' ? linuxArch(dir, arch) : osName === 'darwin' ? 'arm64' : windowsArch(dir, arch);
  if (osName === 'darwin' && arch != null && arch !== 'arm64') {
    problems.push(`darwin/${arch} is not a supported architecture; macOS packages are arm64 only`);
  }
  if (resolved == null) {
    const folder = osName === 'linux' ? 'linux' : 'win32';
    problems.push(
      `${folder} holds both x64 and arm64, so the architecture is ambiguous; pass --arch=x64 or --arch=arm64`,
    );
  } else {
    const runtime = join(runtimeRoot(osName), osName, resolved);
    if (!existsSync(join(dir, runtime, 'onnxruntime_binding.node')))
      problems.push(missing(runtime, 'onnxruntime_binding.node'));
    if (osName === 'win32' && !existsSync(join(dir, runtime, 'onnxruntime.dll')))
      problems.push(missing(runtime, 'onnxruntime.dll'));
    if (osName === 'linux' && !hasRuntimeFile(join(dir, runtime), (name) => name.startsWith('libonnxruntime.so')))
      problems.push(missing(runtime, 'libonnxruntime.so'));
    if (
      osName === 'darwin' &&
      !hasRuntimeFile(join(dir, runtime), (name) => name.startsWith('libonnxruntime') && name.endsWith('.dylib'))
    )
      problems.push(missing(runtime, 'libonnxruntime.dylib'));
  }

  const foreign = { win32: ['darwin', 'linux'], linux: ['darwin', 'win32'], darwin: ['linux', 'win32'] };
  const onnx = join(dir, onnxDir(osName));
  if (existsSync(onnx)) {
    // Code stays in the archive, which is checked before it is loaded; only what the system loads itself is outside it.
    for (const name of readdirSync(onnx)) {
      if (name !== 'bin')
        problems.push(
          `${posix(join(onnxDir(osName), name))} is unpacked from the archive: only the binaries belong outside it`,
        );
    }
    const otherArch =
      resolved == null || osName === 'darwin' ? null : ARCHS.find((candidate) => candidate !== resolved);
    for (const e of walk(onnx)) {
      if (!e.folder && FORBIDDEN_FILES.includes(e.name))
        problems.push(`${posix(e.rel)} is in the package, and is not open source`);
      if (e.folder && foreign[osName].includes(e.name))
        problems.push(`${posix(e.rel)} is in the package, and is for another platform`);
      if (otherArch && e.folder && isArchFolder(e.rel, osName, otherArch))
        problems.push(`${posix(e.rel)} is in the package, and is for another platform`);
      if (osName === 'darwin' && e.folder && isArchFolder(e.rel, 'darwin', 'x64'))
        problems.push(`${posix(e.rel)} is in the package, and is not a supported architecture`);
    }
  }
  const asar = join(dir, rootName, 'app.asar');
  if (existsSync(asar)) {
    try {
      problems.push(...asarLeakProblems(listAsarEntries(asar)));
    } catch (error) {
      if (!(error instanceof Error)) throw error;
    }
  }
  problems.push(...archiveLeaks(asar));
  return problems;
}

// Electron's fuse wire: this sentinel, a version byte, a length byte, then one byte a fuse ('0' off, '1' on,
// 'r' removed). The order is FuseV1Options in @electron/fuses. A universal Mac binary holds one wire a slice.
const FUSE_SENTINEL = 'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX';
const FUSE_WIRE_VERSION = 1;
const FUSES = [
  { index: 0, name: 'RunAsNode', on: false },
  { index: 3, name: 'EnableNodeCliInspectArguments', on: false },
  { index: 4, name: 'EnableEmbeddedAsarIntegrityValidation', on: true },
  { index: 5, name: 'OnlyLoadAppFromAsar', on: true },
];
// The paid app must also ignore NODE_OPTIONS; the free app leaves it as Electron ships it.
const PAID_FUSES = [...FUSES, { index: 2, name: 'EnableNodeOptionsEnvironmentVariable', on: false }];

/** The file that holds the fuses, relative to the unpacked app, named as electron-builder names it. */
function programPath(platform) {
  if (platform === 'darwin') return join('Frameworks', 'Electron Framework.framework', 'Electron Framework');
  const pkg = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'));
  return platform === 'linux' ? pkg.name.toLowerCase() : `${pkg.build.productName}.exe`;
}

/** What is wrong with the wire that starts at `at`, just after the sentinel. */
function wireProblems(program, at, rel, fuses) {
  const version = program[at];
  const length = program[at + 1];
  if (version !== FUSE_WIRE_VERSION || length === undefined || at + 2 + length > program.length)
    return [`${rel} holds fuse data that cannot be read`];
  return fuses.flatMap(({ index, name, on }) => {
    const expected = on ? 'on' : 'off';
    if (index >= length) return [`${rel} has no fuse ${name}; it must be ${expected}`];
    if (program[at + 2 + index] === (on ? '1' : '0').charCodeAt(0)) return [];
    return [`${rel}: the fuse ${name} must be ${expected}`];
  });
}

/** What is wrong with the fuses of the packed program in `dir`: an empty list when they are as they should be.
 *  `platform` is `win32`, `darwin` or `linux`; omit it to check a Windows package. `paid` is the paid app. */
export function checkFuses(dir, platform, { paid = false } = {}) {
  const rel = posix(programPath(platform ?? 'win32'));
  const file = join(dir, rel);
  if (!existsSync(file)) return [`${rel} is missing: the fuses of the packed program cannot be read`];
  const program = readFileSync(file);
  const problems = [];
  let found = program.indexOf(FUSE_SENTINEL);
  if (found === -1) return [`${rel} holds no fuse data`];
  while (found !== -1) {
    problems.push(...wireProblems(program, found + FUSE_SENTINEL.length, rel, paid ? PAID_FUSES : FUSES));
    found = program.indexOf(FUSE_SENTINEL, found + FUSE_SENTINEL.length);
  }
  return [...new Set(problems)];
}

const LEAK_ROOTS = ['src', 'tests', 'scripts', 'resources'];

/** Paths inside an asar header. A directory and each file under it are included. */
function archivePaths(node, prefix = '') {
  const files = node && typeof node === 'object' ? node.files : null;
  if (files == null || typeof files !== 'object') return [];
  return Object.entries(files).flatMap(([name, child]) => {
    const rel = prefix === '' ? name : `${prefix}/${name}`;
    const nested = child && typeof child === 'object' && child.files != null ? archivePaths(child, rel) : [];
    return [rel, ...nested];
  });
}

function isEnvFile(rel) {
  const name = rel.slice(rel.lastIndexOf('/') + 1);
  return name === '.env' || name.startsWith('.env.');
}

function isRepoLeak(rel) {
  if (isEnvFile(rel)) return true;
  if (rel === 'out/main/testing' || rel.startsWith('out/main/testing/')) return true;
  return LEAK_ROOTS.some((root) => rel === root || rel.startsWith(`${root}/`));
}

/** Entries in `app.asar` that must not ship. An empty list when the archive is absent or clean. */
function archiveLeaks(file) {
  if (!existsSync(file)) return [];
  let header;
  try {
    header = readAsarHeader(file);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return [`resources/app.asar could not be read: ${detail}`];
  }
  return archivePaths(header)
    .filter(isRepoLeak)
    .map((rel) => `resources/app.asar holds ${rel}, which is not part of the built app`);
}

function readAsarHeader(file) {
  const fd = openSync(file, 'r');
  try {
    const sizeBuf = Buffer.alloc(8);
    if (readSync(fd, sizeBuf, 0, 8, 0) !== 8) throw new Error('header size is short');
    if (sizeBuf.readUInt32LE(0) !== 4) throw new Error('header size is not a pickle');
    const headerSize = sizeBuf.readUInt32LE(4);
    if (headerSize < 8 || headerSize > 64 * 1024 * 1024) throw new Error('header size is out of range');
    const headerBuf = Buffer.alloc(headerSize);
    if (readSync(fd, headerBuf, 0, headerSize, 8) !== headerSize) throw new Error('header is short');
    const jsonLen = headerBuf.readInt32LE(4);
    if (jsonLen < 2 || 8 + jsonLen > headerBuf.length) throw new Error('header text is out of range');
    const parsed = JSON.parse(headerBuf.subarray(8, 8 + jsonLen).toString('utf8'));
    if (parsed == null || typeof parsed !== 'object' || parsed.files == null)
      throw new Error('header has no file list');
    return parsed;
  } finally {
    closeSync(fd);
  }
}

function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
  const dir = resolve(parsed.folder ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'release', 'win-unpacked'));
  if (!existsSync(dir)) {
    console.error(`No unpacked app at ${dir}: pack the installer first.`);
    process.exit(1);
  }
  const platform = parsed.platform ?? inferPlatform(dir);
  if (platform == null) {
    console.error(
      'The package holds more than one operating system runtime; pass --platform=win32, --platform=darwin or --platform=linux.',
    );
    process.exit(1);
  }
  const fuses = checkFuses(dir, platform, { paid: parsed.paid });
  const problems = [...checkPackage(dir, parsed.arch, platform), ...fuses];
  for (const p of problems) console.error(p);
  if (problems.length) process.exit(1);
  console.log(`The package at ${dir} holds what it should.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
