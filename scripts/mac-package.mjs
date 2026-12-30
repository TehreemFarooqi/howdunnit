// The unsigned Apple silicon package: arm64 dmg and zip only.
// A platform `files` list that is only exclusions is treated as "everything", which packs the
// repository into app.asar. Each platform list therefore repeats the root allowlist (`out/**`
// and the test-build exclusion) and then drops the other systems' ONNX runtimes.
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ONNX = 'node_modules/onnxruntime-node/bin/napi-v6/';
const USAGE_KEYS = [
  'NSAudioCaptureUsageDescription',
  'NSMicrophoneUsageDescription',
  // A project's folder: macOS gives these as the reason when it asks about one of them.
  'NSDesktopFolderUsageDescription',
  'NSDocumentsFolderUsageDescription',
  'NSDownloadsFolderUsageDescription',
  'NSRemovableVolumesUsageDescription',
  'NSNetworkVolumesUsageDescription',
];
// Electron's own Info.plist asks for these. The app opens neither a camera nor Bluetooth, so no Mac package carries
// them; macOS stops an app that opens one without its key.
const UNUSED_USAGE_KEYS = [
  'NSCameraUsageDescription',
  'NSBluetoothAlwaysUsageDescription',
  'NSBluetoothPeripheralUsageDescription',
];
const ARCH_BY_NUMBER = ['ia32', 'x64', 'armv7l', 'arm64', 'universal'];
// The names each Mac package goes by: the free app's, and the paid app's (scripts/store-package.mjs).
const ARTIFACT = {
  free: { prefix: 'howdunnit', app: 'howdunnit.app' },
  paid: { prefix: 'Howdunnit', app: 'Howdunnit.app' },
};
const PAID_APP_ID = 'com.howdunnit.app';
const PAID_SCHEME = 'howdunnit';
const RUNTIME_FOLDERS = ['darwin/arm64', 'darwin/x64', 'linux/x64', 'linux/arm64', 'win32/x64', 'win32/arm64'];
const BRACE = '{,/**/*}';

/** `${arch}`, `${os}` and `${/*}` as electron-builder expands them for a target. */
export function expandPackPattern(pattern, os, arch) {
  const expanded = pattern.replaceAll('${arch}', arch).replaceAll('${os}', os).replaceAll('${/*}', BRACE);
  const leftover = /\$\{([^}]+)\}/.exec(expanded);
  if (leftover) throw new Error(`cannot expand pattern "${pattern}": macro ${leftover[1]} is not defined`);
  return expanded;
}

function exclusionHit(body, file) {
  if (body === '**/*') return true;
  if (body.endsWith(BRACE)) return under(body.slice(0, -BRACE.length), file);
  return file === body;
}

/** True when `file` is `base` itself or a file under it. `base` may end in `/!(name)`. */
function under(base, file) {
  const neg = /^(.*)\/!\(([^)]+)\)$/.exec(base);
  if (!neg) return file === base || file.startsWith(`${base}/`);
  const prefix = neg[1];
  if (!file.startsWith(`${prefix}/`)) return false;
  const child = file.slice(prefix.length + 1).split('/')[0];
  return child !== neg[2];
}

/** Whether electron-builder's node-module copy keeps `file` under these patterns. */
function fileKept(file, patterns) {
  let match = false;
  for (const pattern of patterns) {
    const negate = pattern.startsWith('!');
    if (match !== negate) continue;
    const hit = exclusionHit(negate ? pattern.slice(1) : pattern, file);
    match = negate ? !hit : hit;
  }
  return match;
}

/**
 * Which ONNX runtime folders a build for `os` (`mac`, `win` or `linux`) and `arch` keeps.
 * Positive patterns are ignored: the node-module copy only applies exclusions, after including everything.
 */
export function runtimeFoldersKept(patterns, os, arch) {
  const exclusions = ['**/*'];
  for (const pattern of patterns) {
    if (typeof pattern !== 'string') throw new Error('only string file patterns are supported');
    if (!pattern.startsWith('!')) continue;
    exclusions.push(expandPackPattern(pattern, os, arch));
  }
  return RUNTIME_FOLDERS.filter((folder) => fileKept(`${ONNX}${folder}/onnxruntime_binding.node`, exclusions));
}

function asList(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

/** Root `files` plus that platform's own `files`, which is how the packager stacks them. */
export function platformPatterns(build, platformKey) {
  return [...asList(build?.files), ...asList(build?.[platformKey]?.files)];
}

function keptProblem(build, platformKey, os, arch, expected) {
  const kept = runtimeFoldersKept(platformPatterns(build, platformKey), os, arch);
  if (kept.join(',') === expected.join(',')) return null;
  return `${platformKey} ${arch} keeps [${kept.join(', ')}]`;
}

/** Why `build.icon` cannot become a Mac icon, or an empty list. An SVG is rasterized at 1024 by the packager. */
export function iconProblems(icon, dir) {
  if (typeof icon !== 'string' || icon === '') return ['mac.icon is missing'];
  const file = join(dir, icon);
  if (!existsSync(file)) return [`mac.icon ${icon} is missing`];
  if (icon.endsWith('.svg') || icon.endsWith('.icns')) return [];
  if (!icon.endsWith('.png')) return ['mac.icon must be an svg, an icns, or a png of at least 512'];
  const buf = readFileSync(file);
  const width = buf.length >= 24 ? buf.readUInt32BE(16) : 0;
  const height = buf.length >= 24 ? buf.readUInt32BE(20) : 0;
  if (width < 512 || height < 512) return [`mac.icon is ${width} by ${height}; an icns needs at least 512`];
  return [];
}

function targetProblems(mac) {
  const problems = [];
  const targets = asList(mac?.target).map((item) =>
    typeof item === 'string' ? { target: item, arch: null } : { target: item?.target, arch: item?.arch ?? null },
  );
  for (const name of ['dmg', 'zip']) {
    if (!targets.some((t) => t.target === name)) problems.push(`mac target ${name} is missing`);
  }
  for (const t of targets) {
    const archs = asList(t.arch);
    if (archs.length !== 1 || archs[0] !== 'arm64')
      problems.push(`mac target ${t.target ?? 'unknown'} is not arm64 only`);
    if (t.target !== 'dmg' && t.target !== 'zip') problems.push(`mac target ${t.target} is not dmg or zip`);
  }
  return problems;
}

/**
 * Why this build config cannot ship an unsigned arm64-only Mac package, or leave Windows and Linux
 * runtime folders as they are. An empty list means it can.
 */
export function macConfigProblems(build, dir = root) {
  const problems = [];
  const mac = build?.mac;
  if (mac == null) problems.push('build.mac is missing');
  problems.push(...targetProblems(mac));
  if (mac?.category !== 'public.app-category.developer-tools') problems.push('mac.category is not developer-tools');
  if (mac?.identity !== null && mac?.identity !== '-') problems.push('mac.identity is not null or ad hoc');
  if (mac?.hardenedRuntime !== false) problems.push('mac.hardenedRuntime is not false');
  if (mac?.gatekeeperAssess !== false) problems.push('mac.gatekeeperAssess is not false');
  if (mac?.defaultArch !== 'arm64') problems.push('mac.defaultArch is not arm64');
  if (mac?.minimumSystemVersion !== '14.2') problems.push('mac.minimumSystemVersion is not 14.2');
  const info = mac?.extendInfo ?? {};
  for (const key of USAGE_KEYS) {
    if (typeof info[key] !== 'string' || info[key].trim() === '') problems.push(`${key} is missing`);
  }
  if (build?.beforePack !== './scripts/mac-package.mjs') problems.push('beforePack is not the mac pack check');
  if (build?.afterPack !== './scripts/mac-package.mjs')
    problems.push('afterPack does not take the unused usage keys out');
  problems.push(...iconProblems(mac?.icon, dir));
  for (const problem of [
    keptProblem(build, 'mac', 'mac', 'arm64', ['darwin/arm64']),
    keptProblem(build, 'mac', 'mac', 'x64', ['darwin/x64']),
    keptProblem(build, 'win', 'win', 'x64', ['win32/x64']),
    keptProblem(build, 'win', 'win', 'arm64', ['win32/arm64']),
    keptProblem(build, 'linux', 'linux', 'x64', ['linux/x64']),
    keptProblem(build, 'linux', 'linux', 'arm64', ['linux/arm64']),
  ]) {
    if (problem) problems.push(problem);
  }
  const shipped = asList(build?.extraResources).map((item) => (typeof item === 'string' ? item : item?.to));
  for (const name of ['models', 'LICENSE.txt', 'THIRD_PARTY_NOTICES.txt']) {
    if (!shipped.includes(name)) problems.push(`extraResources does not ship ${name}`);
  }
  if (build?.win?.target == null || JSON.stringify(build.win.target) !== JSON.stringify(['nsis']))
    problems.push('win target is not nsis');
  if (build?.artifactName !== 'howdunnit-Setup-${version}-${arch}.${ext}')
    problems.push('artifactName no longer names the arch');
  return problems;
}

/** The arch electron-builder passes, as its name. A number uses the Arch enum. */
export function archName(arch) {
  if (typeof arch === 'number') {
    const name = ARCH_BY_NUMBER[arch];
    if (!name) throw new Error(`macOS packages are arm64 only; refusing unknown arch ${arch}.`);
    return name;
  }
  if (typeof arch !== 'string' || arch === '')
    throw new Error('macOS packages are arm64 only; refusing a missing arch.');
  return arch;
}

/**
 * Refuses a Mac package that is not arm64. Windows and Linux builds are left alone.
 * `platform` is electron-builder's `electronPlatformName` (`darwin`, `win32`, `linux`).
 */
export function assertMacPack(platform, arch) {
  if (platform !== 'darwin' && platform !== 'win32' && platform !== 'linux')
    throw new Error(`macOS pack check needs a platform; got ${platform}.`);
  if (platform !== 'darwin') return;
  const name = archName(arch);
  if (name !== 'arm64') throw new Error(`macOS packages are arm64 only; refusing ${name}.`);
}

/** electron-builder hook. Named `beforePack` so the packager calls it for every platform. */
export async function beforePack(context) {
  assertMacPack(context?.electronPlatformName, context?.arch);
}

/** The Info.plist of the app and of everything bundled in it, as paths from the app. */
function infoPlists(appDir) {
  return walk(appDir)
    .map((rel) => rel.replaceAll('\\', '/'))
    .filter((rel) => /(^|\/)Contents\/Info\.plist$/.test(rel));
}

/** XML plist text without the usage keys the app has no use for, each with its sentence. */
export function withoutUnusedUsageKeys(plistText) {
  const entry = new RegExp(
    `[ \\t]*<key>(?:${UNUSED_USAGE_KEYS.join('|')})</key>\\s*(?:<string>[^<]*</string>|<string\\s*/>)(?:\\r?\\n)?`,
    'g',
  );
  return plistText.replace(entry, '');
}

/**
 * electron-builder hook, run after the app and its helpers are laid out and before they are signed. It deletes the
 * keys: `mac.extendInfo` can only set one.
 */
export async function afterPack(context) {
  if (context?.electronPlatformName !== 'darwin') return;
  const app = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  for (const rel of infoPlists(app)) {
    const file = join(app, rel);
    const text = readFileSync(file, 'utf8');
    const kept = withoutUnusedUsageKeys(text);
    if (kept !== text) writeFileSync(file, kept);
  }
}

/** The unused usage keys any Info.plist in the app still has. */
function unusedUsageProblems(appDir) {
  return infoPlists(appDir).flatMap((rel) => {
    const xml = plistXml(join(appDir, rel));
    return UNUSED_USAGE_KEYS.filter((key) => xml.includes(`<key>${key}</key>`)).map(
      (key) => `${rel} has ${key}, for something the app never opens`,
    );
  });
}

function usageValue(text, key) {
  const plutil = new RegExp(`"${key}"\\s*=>\\s*"((?:\\\\.|[^"\\\\])*)"`).exec(text);
  if (plutil) return plutil[1].replaceAll('\\"', '"').replaceAll('\\\\', '\\');
  const xml = new RegExp(`<key>\\s*${key}\\s*</key>\\s*<string>([\\s\\S]*?)</string>`).exec(text);
  if (!xml) return null;
  return xml[1].replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
}

/** Missing or blank usage strings in `plutil -p` output or an XML Info.plist. */
export function usageProblems(plistText) {
  const problems = [];
  for (const key of USAGE_KEYS) {
    const value = usageValue(plistText ?? '', key);
    if (value == null) problems.push(`${key} is missing`);
    else if (value.trim() === '') problems.push(`${key} is empty`);
  }
  return problems;
}

/** `lipo -archs` or `file` output that is not arm64 alone. */
export function archProblems(toolOutput) {
  const text = (toolOutput ?? '').trim();
  const arm = /\barm64\b/.test(text);
  const intel = /\bx86_64\b/.test(text) || /\bi386\b/.test(text);
  if (!arm || intel) return [`the main binary is not arm64 only (${text || 'empty'})`];
  return [];
}

function artifactPattern(paid, ext) {
  const { prefix } = paid ? ARTIFACT.paid : ARTIFACT.free;
  return new RegExp(`^${prefix}-.+-arm64\\.(${ext})$`);
}

/** Release-folder names: one arm64 dmg and one arm64 zip of the free app, or with `paid` of the paid app, and
 *  no other-arch product. */
export function artifactProblems(names, { paid = false } = {}) {
  const problems = [];
  const bases = names.map((name) => basename(name));
  for (const name of bases) {
    if (/(x64|x86_64|universal|ia32)/i.test(name) && /\.(dmg|zip)$/i.test(name))
      problems.push(`${name} is not an arm64-only macOS artifact`);
  }
  const dmgs = bases.filter((name) => artifactPattern(paid, 'dmg').test(name));
  const zips = bases.filter((name) => artifactPattern(paid, 'zip').test(name));
  if (dmgs.length !== 1) problems.push(`expected one arm64 dmg, found ${dmgs.length}`);
  if (zips.length !== 1) problems.push(`expected one arm64 zip, found ${zips.length}`);
  return problems;
}

function walk(dir, base = dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    const rel = path.slice(base.length + 1);
    return entry.isDirectory() ? [rel, ...walk(path, base)] : [rel];
  });
}

/**
 * Paths in an asar that must not ship: the repository, the test build, a second copy of
 * resources/, or an env file. `entries` are paths relative to the archive root.
 */
export function asarLeakProblems(entries) {
  const paths = entries.map((entry) => entry.replaceAll('\\', '/').replace(/^\.\//, ''));
  const problems = [];
  const has = (bare, prefix) => paths.some((entry) => entry === bare || entry.startsWith(prefix));
  if (has('src', 'src/')) problems.push('app.asar contains src/');
  if (has('tests', 'tests/')) problems.push('app.asar contains tests/');
  if (has('scripts', 'scripts/')) problems.push('app.asar contains scripts/');
  if (has('out/main/testing', 'out/main/testing/')) problems.push('app.asar contains out/main/testing/');
  if (has('resources', 'resources/')) problems.push('app.asar contains resources/');
  if (paths.some((entry) => entry.startsWith('.env'))) problems.push('app.asar contains .env');
  return problems;
}

/** File paths in an asar, from its header. No extra package: the header is a size pickle and a JSON pickle. */
export function listAsarEntries(file) {
  const fd = openSync(file, 'r');
  try {
    const sizeBuf = Buffer.alloc(8);
    if (readSync(fd, sizeBuf, 0, 8, 0) !== 8) throw new Error(`app.asar header is truncated: ${file}`);
    const headerPickleSize = sizeBuf.readUInt32LE(4);
    const headerBuf = Buffer.alloc(headerPickleSize);
    if (readSync(fd, headerBuf, 0, headerPickleSize, 8) !== headerPickleSize)
      throw new Error(`app.asar header is truncated: ${file}`);
    const jsonLength = headerBuf.readInt32LE(4);
    const header = JSON.parse(headerBuf.subarray(8, 8 + jsonLength).toString('utf8'));
    const entries = [];
    const walkHeader = (node, prefix) => {
      for (const [name, info] of Object.entries(node ?? {})) {
        const rel = prefix ? `${prefix}/${name}` : name;
        if (info && typeof info === 'object' && info.files) walkHeader(info.files, rel);
        else entries.push(rel);
      }
    };
    walkHeader(header.files, '');
    return entries;
  } finally {
    closeSync(fd);
  }
}

/** Why an unpacked `napi-v6` tree is not a darwin arm64 runtime. Empty when it is only that runtime. */
export function darwinOnnxProblems(napiDir) {
  const problems = [];
  if (!existsSync(napiDir)) {
    problems.push('napi-v6 is missing');
    return problems;
  }
  for (const name of readdirSync(napiDir)) {
    if (name !== 'darwin') problems.push(`${name} is in the package, and is for another platform`);
  }
  const darwin = join(napiDir, 'darwin');
  if (!existsSync(darwin)) {
    problems.push('darwin/arm64 is missing');
    return problems;
  }
  for (const name of readdirSync(darwin)) {
    if (name !== 'arm64') problems.push(`darwin/${name} is in the package, and is not arm64`);
  }
  const arm = join(darwin, 'arm64');
  if (!existsSync(join(arm, 'onnxruntime_binding.node')))
    problems.push('darwin/arm64/onnxruntime_binding.node is missing');
  const dylibs = existsSync(arm) ? readdirSync(arm).filter((name) => /^libonnxruntime.*\.dylib$/.test(name)) : [];
  if (dylibs.length === 0) problems.push('darwin/arm64/libonnxruntime*.dylib is missing');
  return problems;
}

/** Files under an unpacked napi-v6 tree, relative to it. */
export function onnxFiles(napiDir) {
  if (!existsSync(napiDir)) return [];
  return walk(napiDir).filter((rel) => statSync(join(napiDir, rel)).isFile());
}

/** What is wrong with the paid app's Info.plist, as XML: its id, its link and its refusal of downgrades. */
function paidPlistProblems(xml) {
  const problems = [];
  const id = /<key>CFBundleIdentifier<\/key>\s*<string>([^<]*)<\/string>/.exec(xml)?.[1];
  if (id !== PAID_APP_ID) problems.push(`CFBundleIdentifier is ${id ?? 'missing'}, not ${PAID_APP_ID}`);
  const schemes = [...xml.matchAll(/<key>CFBundleURLSchemes<\/key>\s*<array>([\s\S]*?)<\/array>/g)];
  if (!schemes.some((match) => match[1].includes(`<string>${PAID_SCHEME}</string>`)))
    problems.push(`the ${PAID_SCHEME}:// link is not declared`);
  if (!/<key>ElectronSquirrelPreventDowngrades<\/key>\s*<true\s*\/>/.test(xml))
    problems.push('ElectronSquirrelPreventDowngrades is not true');
  return problems;
}

/** Why the paid app's archive is not the paid build alone: it holds out-store/ and nothing of out/. */
function paidAsarProblems(entries) {
  const paths = entries.map((entry) => entry.replaceAll('\\', '/'));
  const problems = [];
  if (paths.some((entry) => entry.startsWith('out/'))) problems.push('app.asar contains out/');
  if (!paths.includes('out-store/main/index.js')) problems.push('app.asar does not hold out-store/main/index.js');
  if (paths.some((entry) => entry.startsWith('out-store/main/testing/')))
    problems.push('app.asar contains out-store/main/testing/');
  return problems;
}

/** An Info.plist as XML text, whichever form it is stored in. Off macOS only an XML plist can be read. */
function plistXml(plistPath) {
  if (process.platform !== 'darwin') return readFileSync(plistPath, 'utf8');
  return execFileSync('plutil', ['-convert', 'xml1', '-o', '-', plistPath], { encoding: 'utf8' });
}

/** What is wrong with an unpacked `howdunnit.app`: resources, and darwin/arm64 only. With `paid`, an unpacked
 *  `Howdunnit.app`, and also its identity and which build it holds. */
export function macAppProblems(appDir, { paid = false } = {}) {
  const problems = [];
  if (paid) {
    if (basename(appDir) !== ARTIFACT.paid.app)
      problems.push(`the app is ${basename(appDir)}, not ${ARTIFACT.paid.app}`);
    const plist = join(appDir, 'Contents', 'Info.plist');
    if (!existsSync(plist)) problems.push('Contents/Info.plist is missing');
    else {
      const xml = plistXml(plist);
      problems.push(...paidPlistProblems(xml), ...usageProblems(xml));
    }
    const archive = join(appDir, 'Contents', 'Resources', 'app.asar');
    if (!existsSync(archive)) problems.push('Resources/app.asar is missing');
    else problems.push(...paidAsarProblems(listAsarEntries(archive)));
  }
  const resources = join(appDir, 'Contents', 'Resources');
  const models = join(resources, 'models');
  if (!existsSync(models) || readdirSync(models).length === 0) problems.push('Resources/models is missing or empty');
  if (!existsSync(join(resources, 'LICENSE.txt'))) problems.push('Resources/LICENSE.txt is missing');
  if (!existsSync(join(resources, 'THIRD_PARTY_NOTICES.txt')))
    problems.push('Resources/THIRD_PARTY_NOTICES.txt is missing');
  const macos = join(appDir, 'Contents', 'MacOS');
  if (!existsSync(macos) || readdirSync(macos).length === 0) problems.push('Contents/MacOS has no binary');
  const asar = join(resources, 'app.asar');
  if (existsSync(asar)) problems.push(...asarLeakProblems(listAsarEntries(asar)));
  const napi = join(resources, 'app.asar.unpacked', 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6');
  problems.push(...darwinOnnxProblems(napi));
  problems.push(...unusedUsageProblems(appDir));
  return problems;
}

/** Print the onnx files inside an unpacked Mac app. The macOS job log is the record of what shipped. */
export function logOnnx(appDir) {
  const napi = join(
    appDir,
    'Contents',
    'Resources',
    'app.asar.unpacked',
    'node_modules',
    'onnxruntime-node',
    'bin',
    'napi-v6',
  );
  const files = onnxFiles(napi);
  if (files.length === 0) console.log('onnx (none)');
  for (const file of files) console.log(`onnx ${file}`);
}

/**
 * A non-empty `mac-x64`, `mac-universal` or `mac-ia32` directory is an artifact of a build this
 * package refuses. An empty directory is not: the packager creates the folder before the arch check throws.
 * With `defaultArch` arm64 the accepted unpacked app is `mac`, so that name is not foreign.
 */
export function foreignOutputProblems(dir) {
  const problems = [];
  if (!existsSync(dir)) return problems;
  for (const name of readdirSync(dir)) {
    if (!/^(mac-x64|mac-universal|mac-ia32)$/.test(name)) continue;
    if (readdirSync(join(dir, name)).length > 0) problems.push(`${name} is not an arm64-only macOS artifact`);
  }
  return problems;
}

/** Product `.app` directories under a release folder. Helper apps inside `Contents/Frameworks` are part of the product. */
export function appBundles(dir) {
  return walk(dir).filter((rel) => rel.endsWith('.app') && !rel.slice(0, -'.app'.length).includes('.app'));
}

function plistProblems(plistPath) {
  if (!existsSync(plistPath)) return ['Contents/Info.plist is missing'];
  if (process.platform === 'darwin')
    return usageProblems(execFileSync('plutil', ['-p', plistPath], { encoding: 'utf8' }));
  return usageProblems(readFileSync(plistPath, 'utf8'));
}

function binaryArchProblems(appDir) {
  if (process.platform !== 'darwin') return [];
  const macos = join(appDir, 'Contents', 'MacOS');
  const bins = existsSync(macos) ? readdirSync(macos).filter((name) => !name.startsWith('.')) : [];
  if (bins.length === 0) return ['Contents/MacOS has no binary'];
  const bin = join(macos, bins[0]);
  let text;
  try {
    text = execFileSync('lipo', ['-archs', bin], { encoding: 'utf8' });
  } catch (error) {
    try {
      text = execFileSync('file', ['-b', bin], { encoding: 'utf8' });
    } catch {
      const failed = error instanceof Error ? error.message : String(error);
      text = failed;
    }
  }
  return archProblems(text);
}

/** The release directory's dmg, zip and the app inside the arm64 zip. */
export function releaseProblems(dir, { paid = false } = {}) {
  const names = readdirSync(dir);
  const problems = [...artifactProblems(names, { paid }), ...foreignOutputProblems(dir)];
  const bundles = appBundles(dir);
  for (const bundle of bundles) {
    if (/(x64|x86_64|universal|ia32)/i.test(bundle)) problems.push(`${bundle} is not an arm64-only macOS artifact`);
  }
  const zip = names.find((name) => artifactPattern(paid, 'zip').test(name));
  if (!zip) return problems;
  const unpacked = mkdtempSync(join(tmpdir(), 'mac-package-'));
  try {
    if (process.platform === 'darwin') execFileSync('ditto', ['-xk', join(dir, zip), unpacked]);
    else execFileSync('unzip', ['-q', join(dir, zip), '-d', unpacked]);
    const apps = appBundles(unpacked).map((rel) => join(unpacked, rel));
    if (apps.length !== 1) problems.push(`the arm64 zip holds ${apps.length} apps`);
    else {
      logOnnx(apps[0]);
      problems.push(...macAppProblems(apps[0], { paid }));
      // The paid app's checks read its usage sentences themselves.
      if (!paid) problems.push(...plistProblems(join(apps[0], 'Contents', 'Info.plist')));
      problems.push(...binaryArchProblems(apps[0]));
    }
  } finally {
    rmSync(unpacked, { recursive: true, force: true });
  }
  for (const name of names.filter((entry) => artifactPattern(paid, 'dmg|zip').test(entry))) {
    console.log(`${name} ${statSync(join(dir, name)).size} bytes`);
  }
  return problems;
}

export function parseMacArgs(argv) {
  let app;
  let paid = false;
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--app') {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new Error('--app needs a path to the .app bundle.');
      if (app !== undefined) throw new Error('--app was given more than once.');
      app = value;
      continue;
    }
    if (arg === '--paid') {
      paid = true;
      continue;
    }
    if (arg.startsWith('--'))
      throw new Error(
        `Unknown flag ${arg}.\nUsage: node scripts/mac-package.mjs [--paid] [--app <app>] [<release dir>]`,
      );
    positional.push(arg);
  }
  if (positional.length > 1) throw new Error('mac-package takes one release directory.');
  if (app && positional.length > 0) throw new Error('pass --app or a release directory, not both.');
  return { app, release: positional[0], ...(paid ? { paid } : {}) };
}

function main() {
  let parsed;
  try {
    parsed = parseMacArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
  const problems = [];
  if (parsed.app) {
    logOnnx(parsed.app);
    problems.push(...macAppProblems(parsed.app, { paid: parsed.paid }));
    if (!parsed.paid) problems.push(...plistProblems(join(parsed.app, 'Contents', 'Info.plist')));
    problems.push(...binaryArchProblems(parsed.app));
  } else {
    const dir = parsed.release ?? join(root, 'release');
    if (!existsSync(dir)) {
      console.error(`No release directory at ${dir}.`);
      process.exit(1);
    }
    problems.push(...releaseProblems(dir, { paid: parsed.paid }));
  }
  for (const problem of problems) console.error(problem);
  if (problems.length) process.exit(1);
  console.log(
    parsed.app ? `The app at ${parsed.app} holds what it should.` : 'The macOS package holds what it should.',
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
