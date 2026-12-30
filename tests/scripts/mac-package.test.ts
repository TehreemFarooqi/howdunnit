import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  afterPack,
  archProblems,
  appBundles,
  artifactProblems,
  asarLeakProblems,
  assertMacPack,
  listAsarEntries,
  darwinOnnxProblems,
  foreignOutputProblems,
  beforePack,
  expandPackPattern,
  iconProblems,
  macAppProblems,
  macConfigProblems,
  parseMacArgs,
  runtimeFoldersKept,
  usageProblems,
  withoutUnusedUsageKeys,
} from '../../scripts/mac-package.mjs';
import pkg from '../../package.json';
import { fromRoot } from '../helpers/paths';
import { tempDir } from '../helpers/temp';

const ONNX = '!node_modules/onnxruntime-node/bin/napi-v6/';
const dropDarwin = [`${ONNX}darwin\${/*}`];
const globalOnnx = [
  `${ONNX}win32/!(${'${arch}'})\${/*}`,
  `${ONNX}win32/\${arch}/DirectML.dll`,
  `${ONNX}win32/\${arch}/dxcompiler.dll`,
  `${ONNX}win32/\${arch}/dxil.dll`,
];
const macOnnx = [`${ONNX}linux\${/*}`, `${ONNX}win32\${/*}`, `${ONNX}darwin/!(${'${arch}'})\${/*}`];
const linuxOnnx = [`${ONNX}darwin\${/*}`, `${ONNX}win32\${/*}`, `${ONNX}linux/!(${'${arch}'})\${/*}`];
const winOnnx = [`${ONNX}darwin\${/*}`, `${ONNX}linux\${/*}`];

const usage = {
  NSAudioCaptureUsageDescription: 'Listens to audio playing on this Mac during a meeting you start.',
  NSMicrophoneUsageDescription: 'Uses the microphone during a meeting you start, when you turn it on.',
  NSDesktopFolderUsageDescription: 'Reads the project you connect.',
  NSDocumentsFolderUsageDescription: 'Reads the project you connect.',
  NSDownloadsFolderUsageDescription: 'Reads the project you connect.',
  NSRemovableVolumesUsageDescription: 'Reads the project you connect.',
  NSNetworkVolumesUsageDescription: 'Reads the project you connect.',
};
/** The sentences for the folders and drives a project can sit on, as plist keys. */
const folderKeys = Object.keys(usage).filter((key) => /Folder|Volumes/.test(key));
const folderSentences = folderKeys.map((key) => `<key>${key}</key><string>Reads the project.</string>`).join('');

/** A build config that ships an unsigned arm64 dmg and zip and leaves the other systems' runtimes where they are. */
function goodBuild() {
  return {
    artifactName: 'howdunnit-Setup-${version}-${arch}.${ext}',
    beforePack: './scripts/mac-package.mjs',
    afterPack: './scripts/mac-package.mjs',
    files: [...globalOnnx],
    extraResources: [{ to: 'models' }, { to: 'LICENSE.txt' }, { to: 'THIRD_PARTY_NOTICES.txt' }],
    win: { target: ['nsis'], files: [...winOnnx] },
    linux: { files: [...linuxOnnx] },
    mac: {
      category: 'public.app-category.developer-tools',
      icon: 'icon.svg',
      identity: null,
      hardenedRuntime: false,
      gatekeeperAssess: false,
      defaultArch: 'arm64',
      minimumSystemVersion: '14.2',
      extendInfo: { ...usage } as Record<string, string>,
      target: [
        { target: 'dmg', arch: ['arm64'] },
        { target: 'zip', arch: ['arm64'] },
      ],
      files: macOnnx,
    },
  };
}

function png(dir: string, name: string, width: number, height: number): void {
  const buf = Buffer.alloc(24);
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  writeFileSync(join(dir, name), buf);
}

describe('runtimeFoldersKept', () => {
  it('keeps only the requested darwin arch and drops the other systems', () => {
    const patterns = [...globalOnnx, ...macOnnx];
    expect(runtimeFoldersKept(patterns, 'mac', 'arm64')).toEqual(['darwin/arm64']);
    expect(runtimeFoldersKept(patterns, 'mac', 'x64')).toEqual(['darwin/x64']);
    expect(runtimeFoldersKept([...globalOnnx, ...linuxOnnx], 'linux', 'x64')).toEqual(['linux/x64']);
    expect(runtimeFoldersKept([...globalOnnx, ...winOnnx], 'win', 'arm64')).toEqual(['win32/arm64']);
  });

  it('drops a whole platform, and drops one arch inside a platform', () => {
    expect(runtimeFoldersKept(dropDarwin, 'win', 'x64')).not.toContain('darwin/arm64');
    expect(runtimeFoldersKept([`${ONNX}darwin/!(arm64)\${/*}`], 'mac', 'arm64')).toContain('darwin/arm64');
    expect(runtimeFoldersKept([`${ONNX}darwin/!(arm64)\${/*}`], 'mac', 'arm64')).not.toContain('darwin/x64');
  });

  it('keeps the Windows folder when only the closed DirectML file is excluded', () => {
    const patterns = [`${ONNX}win32/\${arch}/DirectML.dll`, `${ONNX}win32/!(${'${arch}'})\${/*}`];
    expect(runtimeFoldersKept(patterns, 'win', 'arm64')).toEqual([
      'darwin/arm64',
      'darwin/x64',
      'linux/x64',
      'linux/arm64',
      'win32/arm64',
    ]);
  });

  it('refuses a macro it cannot expand and a pattern that is not a string', () => {
    expect(() => expandPackPattern('!x/${missing}', 'mac', 'arm64')).toThrow(/missing/);
    expect(() => runtimeFoldersKept([{}], 'mac', 'arm64')).toThrow(/string/);
  });
});

describe('mac package config', () => {
  it('accepts an unsigned arm64 dmg and zip that keeps only darwin/arm64', () => {
    const dir = tempDir('mac-config-');
    writeFileSync(join(dir, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    expect(macConfigProblems(goodBuild(), dir)).toEqual([]);
  });

  it('names a missing usage string, a non-arm64 target and another operating system runtime', () => {
    const dir = tempDir('mac-config-bad-');
    writeFileSync(join(dir, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    const build = goodBuild();
    build.mac.extendInfo = { NSAudioCaptureUsageDescription: usage.NSAudioCaptureUsageDescription };
    build.mac.target = [
      { target: 'dmg', arch: ['arm64'] },
      { target: 'zip', arch: ['x64'] },
      { target: 'pkg', arch: ['universal'] },
    ];
    build.mac.files = [`${ONNX}darwin/!(arm64)\${/*}`];
    const problems = macConfigProblems(build, dir).join('\n');
    expect(problems).toMatch(/NSMicrophoneUsageDescription/);
    expect(problems).toContain('mac target zip is not arm64 only');
    expect(problems).toContain('mac target pkg is not dmg or zip');
    expect(problems).toMatch(/win32/);
  });

  it('names a dmg whose only arch is x64', () => {
    const dir = tempDir('mac-config-x64-dmg-');
    writeFileSync(join(dir, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    const build = goodBuild();
    build.mac.target = [{ target: 'dmg', arch: ['x64'] }];
    expect(macConfigProblems(build, dir)).toContain('mac target dmg is not arm64 only');
    expect(macConfigProblems(build, dir)).toContain('mac target zip is missing');
  });

  it('names an empty usage string and an icon that is too small for an icns', () => {
    const dir = tempDir('mac-config-icon-');
    png(dir, 'icon.png', 256, 256);
    const build = goodBuild();
    build.mac.icon = 'icon.png';
    build.mac.extendInfo = { ...usage, NSAudioCaptureUsageDescription: '   ' };
    const problems = macConfigProblems(build, dir).join('\n');
    expect(problems).toMatch(/NSAudioCaptureUsageDescription/);
    expect(problems).toMatch(/512/);
    png(dir, 'icon.png', 512, 512);
    build.mac.extendInfo = usage;
    expect(iconProblems('icon.png', dir)).toEqual([]);
  });

  it('names a Windows or Linux build that would pick up another runtime', () => {
    const dir = tempDir('mac-config-win-');
    writeFileSync(join(dir, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    const build = goodBuild();
    build.win.files = [];
    build.linux.files = [];
    const problems = macConfigProblems(build, dir).join('\n');
    expect(problems).toMatch(/win arm64 keeps \[.*darwin\/arm64/);
    expect(problems).toMatch(/linux x64 keeps \[.*darwin\/arm64/);
  });

  it('the repository build config ships that package', () => {
    expect(macConfigProblems(pkg.build)).toEqual([]);
  });

  it('accepts an ad-hoc signing identity', () => {
    const dir = tempDir('mac-config-adhoc-');
    writeFileSync(join(dir, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    const build = goodBuild();
    build.mac.identity = '-' as unknown as null;
    expect(macConfigProblems(build, dir)).toEqual([]);
  });

  it('requires macOS 14.2 as the minimum system version', () => {
    const dir = tempDir('mac-config-minver-');
    writeFileSync(join(dir, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    const missing = goodBuild();
    delete (missing.mac as { minimumSystemVersion?: string }).minimumSystemVersion;
    expect(macConfigProblems(missing, dir).join('\n')).toMatch(/minimumSystemVersion/);
    const older = goodBuild();
    older.mac.minimumSystemVersion = '13.0';
    expect(macConfigProblems(older, dir).join('\n')).toMatch(/minimumSystemVersion/);
  });
});

describe('assertMacPack', () => {
  it('refuses x64, universal and any other Mac arch, and names it', () => {
    expect(() => assertMacPack('darwin', 'x64')).toThrow(/arm64 only; refusing x64/);
    expect(() => assertMacPack('darwin', 'universal')).toThrow(/refusing universal/);
    expect(() => assertMacPack('darwin', 'ia32')).toThrow(/refusing ia32/);
    expect(() => assertMacPack('darwin', 1)).toThrow(/refusing x64/);
    expect(() => assertMacPack('darwin', 4)).toThrow(/refusing universal/);
  });

  it('allows arm64 and does nothing for Windows or Linux', () => {
    expect(() => assertMacPack('darwin', 'arm64')).not.toThrow();
    expect(() => assertMacPack('darwin', 3)).not.toThrow();
    expect(() => assertMacPack('win32', 'x64')).not.toThrow();
    expect(() => assertMacPack('win32', 3)).not.toThrow();
    expect(() => assertMacPack('linux', 'x64')).not.toThrow();
  });

  it('refuses a missing platform or arch', () => {
    expect(() => assertMacPack(undefined, 'arm64')).toThrow(/platform/);
    expect(() => assertMacPack('darwin', undefined)).toThrow(/missing arch/);
    expect(() => assertMacPack('darwin', 9)).toThrow(/unknown arch 9/);
  });

  it('the packager hook uses the same rule', async () => {
    await expect(beforePack({ electronPlatformName: 'darwin', arch: 1 })).rejects.toThrow(/refusing x64/);
    await expect(beforePack({ electronPlatformName: 'win32', arch: 1 })).resolves.toBeUndefined();
  });
});

describe('usage and arch checks', () => {
  const plist = (body: string): string => `<?xml version="1.0" encoding="UTF-8"?>\n<plist><dict>${body}</dict></plist>`;
  const pair = (audio: string, mic: string): string =>
    `<key>NSAudioCaptureUsageDescription</key><string>${audio}</string><key>NSMicrophoneUsageDescription</key><string>${mic}</string>${folderSentences}`;

  it('reads the usage strings from a plist and from plutil output', () => {
    expect(usageProblems(plist(pair('hears the call', 'hears the room')))).toEqual([]);
    const printed = [
      '"NSAudioCaptureUsageDescription" => "hears the call"',
      '"NSMicrophoneUsageDescription" => "hears the room"',
      ...folderKeys.map((key) => `"${key}" => "reads the project"`),
    ].join('\n');
    expect(usageProblems(printed)).toEqual([]);
  });

  it('names a missing or blank usage string', () => {
    expect(
      usageProblems(plist('<key>NSAudioCaptureUsageDescription</key><string>hears the call</string>')).join('\n'),
    ).toMatch(/NSMicrophoneUsageDescription is missing/);
    expect(usageProblems(plist(pair('hears the call', '   '))).join('\n')).toMatch(
      /NSMicrophoneUsageDescription is empty/,
    );
    expect(usageProblems('').join('\n')).toMatch(/NSAudioCaptureUsageDescription is missing/);
  });

  it.each([
    'NSDesktopFolderUsageDescription',
    'NSDocumentsFolderUsageDescription',
    'NSDownloadsFolderUsageDescription',
    'NSRemovableVolumesUsageDescription',
    'NSNetworkVolumesUsageDescription',
  ])('names %s when the question for a project’s folder would give no reason', (key) => {
    const without = pair('hears the call', 'hears the room').replace(`<key>${key}</key>`, '<key>Other</key>');
    expect(usageProblems(plist(without))).toEqual([`${key} is missing`]);
  });

  it('accepts arm64 and rejects intel or a universal binary', () => {
    expect(archProblems('arm64')).toEqual([]);
    expect(archProblems('Mach-O 64-bit executable arm64')).toEqual([]);
    expect(archProblems('x86_64').join('\n')).toMatch(/x86_64/);
    expect(archProblems('arm64 x86_64').join('\n')).toMatch(/arm64 x86_64/);
    expect(archProblems('').join('\n')).toMatch(/empty/);
  });
});

describe('artifact names', () => {
  it('accepts one arm64 dmg and one arm64 zip', () => {
    expect(
      artifactProblems(['howdunnit-Setup-0.3.0-arm64.dmg', 'howdunnit-Setup-0.3.0-arm64.zip', 'mac-arm64']),
    ).toEqual([]);
  });

  it('names an x64 or universal product and a missing zip', () => {
    const problems = artifactProblems([
      'howdunnit-Setup-0.3.0-arm64.dmg',
      'howdunnit-Setup-0.3.0-x64.dmg',
      'howdunnit-Setup-0.3.0-universal.zip',
    ]).join('\n');
    expect(problems).toMatch(/x64\.dmg/);
    expect(problems).toMatch(/universal\.zip/);
    expect(problems).toMatch(/expected one arm64 zip, found 0/);
  });

  it('ignores an empty foreign output directory and names one that holds a file', () => {
    const dir = tempDir('mac-release-');
    mkdirSync(join(dir, 'mac-x64'));
    mkdirSync(join(dir, 'mac'));
    writeFileSync(join(dir, 'mac', 'howdunnit.app'), '');
    expect(foreignOutputProblems(dir)).toEqual([]);
    writeFileSync(join(dir, 'mac-x64', 'howdunnit.app'), '');
    expect(foreignOutputProblems(dir).join('\n')).toMatch(/mac-x64/);
  });
});

function appFixture(options?: { skip?: string; extra?: string }): string {
  const dir = join(tempDir('mac-app-'), 'howdunnit.app');
  const arm = join(
    dir,
    'Contents',
    'Resources',
    'app.asar.unpacked',
    'node_modules',
    'onnxruntime-node',
    'bin',
    'napi-v6',
    'darwin',
    'arm64',
  );
  mkdirSync(arm, { recursive: true });
  mkdirSync(join(dir, 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(join(dir, 'Contents', 'MacOS', 'howdunnit'), 'not a real binary');
  if (options?.skip !== 'binding') writeFileSync(join(arm, 'onnxruntime_binding.node'), 'x');
  if (options?.skip !== 'dylib') writeFileSync(join(arm, 'libonnxruntime.1.dylib'), 'x');
  if (options?.skip !== 'models') {
    mkdirSync(join(dir, 'Contents', 'Resources', 'models', 'model'), { recursive: true });
    writeFileSync(join(dir, 'Contents', 'Resources', 'models', 'model', 'model.onnx'), 'x');
  }
  if (options?.skip !== 'license') writeFileSync(join(dir, 'Contents', 'Resources', 'LICENSE.txt'), 'MIT');
  if (options?.skip !== 'notices')
    writeFileSync(join(dir, 'Contents', 'Resources', 'THIRD_PARTY_NOTICES.txt'), 'notices');
  const audio = 'Hears the call.';
  const mic = options?.skip === 'mic' ? '' : 'Hears the room.';
  const body =
    options?.skip === 'mic-key'
      ? '<key>NSAudioCaptureUsageDescription</key><string>Hears the call.</string>'
      : `<key>NSAudioCaptureUsageDescription</key><string>${audio}</string><key>NSMicrophoneUsageDescription</key><string>${mic}</string>${folderSentences}`;
  writeFileSync(join(dir, 'Contents', 'Info.plist'), `<?xml version="1.0"?><plist><dict>${body}</dict></plist>`);
  if (options?.extra) mkdirSync(join(arm, '..', '..', options.extra), { recursive: true });
  return dir;
}

const CANONICAL_FILES = {
  files: [
    'out/**',
    '!out/THIRD_PARTY_NOTICES.txt',
    '!out/main/testing/**',
    '!node_modules/onnxruntime-node/bin/napi-v6/win32/!(${arch})${/*}',
    '!node_modules/onnxruntime-node/bin/napi-v6/win32/${arch}/DirectML.dll',
    '!node_modules/onnxruntime-node/bin/napi-v6/win32/${arch}/dxcompiler.dll',
    '!node_modules/onnxruntime-node/bin/napi-v6/win32/${arch}/dxil.dll',
  ],
  linux: [
    'out/**',
    '!out/THIRD_PARTY_NOTICES.txt',
    '!out/main/testing/**',
    '!node_modules/onnxruntime-node/bin/napi-v6/darwin${/*}',
    '!node_modules/onnxruntime-node/bin/napi-v6/win32${/*}',
    '!node_modules/onnxruntime-node/bin/napi-v6/linux/!(${arch})${/*}',
  ],
  mac: [
    'out/**',
    '!out/THIRD_PARTY_NOTICES.txt',
    '!out/main/testing/**',
    '!node_modules/onnxruntime-node/bin/napi-v6/linux${/*}',
    '!node_modules/onnxruntime-node/bin/napi-v6/win32${/*}',
    '!node_modules/onnxruntime-node/bin/napi-v6/darwin/!(${arch})${/*}',
  ],
  win: [
    'out/**',
    '!out/THIRD_PARTY_NOTICES.txt',
    '!out/main/testing/**',
    '!node_modules/onnxruntime-node/bin/napi-v6/darwin${/*}',
    '!node_modules/onnxruntime-node/bin/napi-v6/linux${/*}',
  ],
};

describe('asar leaks', () => {
  it('names a repository path, the test build, an env file and a second resources tree', () => {
    const problems = asarLeakProblems([
      'out/main/index.js',
      'src/main/index.ts',
      'tests/scripts/mac-package.test.ts',
      'scripts/mac-package.mjs',
      'out/main/testing/install.js',
      'resources/models/model.onnx',
      '.env',
      '.env.local',
    ]);
    expect(problems).toContain('app.asar contains src/');
    expect(problems).toContain('app.asar contains tests/');
    expect(problems).toContain('app.asar contains scripts/');
    expect(problems).toContain('app.asar contains out/main/testing/');
    expect(problems).toContain('app.asar contains resources/');
    expect(problems).toContain('app.asar contains .env');
  });

  it('accepts an archive that is only the built app', () => {
    expect(asarLeakProblems(['out/main/index.js', 'package.json', 'node_modules/react/index.js'])).toEqual([]);
  });

  it('reads those paths back out of an asar header', () => {
    const header = {
      files: {
        src: { files: { 'index.ts': { size: 1, offset: '0' } } },
        out: { files: { main: { files: { 'index.js': { size: 1, offset: '1' } } } } },
      },
    };
    const text = JSON.stringify(header);
    const bytes = Buffer.from(text, 'utf8');
    const aligned = bytes.length + 4 + ((4 - ((bytes.length + 4) % 4)) % 4);
    const headerPickle = Buffer.alloc(4 + aligned);
    headerPickle.writeUInt32LE(aligned, 0);
    headerPickle.writeInt32LE(bytes.length, 4);
    bytes.copy(headerPickle, 8);
    const sizePickle = Buffer.alloc(8);
    sizePickle.writeUInt32LE(4, 0);
    sizePickle.writeUInt32LE(headerPickle.length, 4);
    const file = join(tempDir('asar-'), 'app.asar');
    writeFileSync(file, Buffer.concat([sizePickle, headerPickle]));
    expect(listAsarEntries(file)).toEqual(['src/index.ts', 'out/main/index.js']);
    expect(asarLeakProblems(listAsarEntries(file))).toContain('app.asar contains src/');
  });

  it('refuses a truncated archive', () => {
    const file = join(tempDir('asar-short-'), 'app.asar');
    writeFileSync(file, Buffer.from([1, 0, 0, 0]));
    expect(() => listAsarEntries(file)).toThrow(/truncated/);
  });
});

describe('canonical onnx file rules', () => {
  it('uses the shared files arrays', () => {
    expect({
      files: pkg.build.files,
      linux: pkg.build.linux.files,
      mac: pkg.build.mac.files,
      win: pkg.build.win.files,
    }).toEqual(CANONICAL_FILES);
  });
});

function napiTree(options?: { skip?: string; extraPlatform?: string; extraDarwin?: string }): string {
  const dir = tempDir('darwin-onnx-');
  const arm = join(dir, 'darwin', 'arm64');
  mkdirSync(arm, { recursive: true });
  if (options?.skip !== 'binding') writeFileSync(join(arm, 'onnxruntime_binding.node'), 'x');
  if (options?.skip !== 'dylib') writeFileSync(join(arm, 'libonnxruntime.1.dylib'), 'x');
  if (options?.extraPlatform) mkdirSync(join(dir, options.extraPlatform, 'x64'), { recursive: true });
  if (options?.extraDarwin) mkdirSync(join(dir, 'darwin', options.extraDarwin), { recursive: true });
  return dir;
}

describe('darwinOnnxProblems', () => {
  it('accepts darwin/arm64 with the binding and a dylib', () => {
    expect(darwinOnnxProblems(napiTree())).toEqual([]);
  });

  it('names a missing binding and a missing dylib', () => {
    expect(darwinOnnxProblems(napiTree({ skip: 'binding' })).join('\n')).toMatch(/onnxruntime_binding\.node/);
    expect(darwinOnnxProblems(napiTree({ skip: 'dylib' })).join('\n')).toMatch(/libonnxruntime/);
  });

  it('names a binary from another platform and a non-arm64 darwin folder', () => {
    expect(darwinOnnxProblems(napiTree({ extraPlatform: 'linux' })).join('\n')).toMatch(/linux/);
    expect(darwinOnnxProblems(napiTree({ extraPlatform: 'win32' })).join('\n')).toMatch(/win32/);
    expect(darwinOnnxProblems(napiTree({ extraDarwin: 'x64' })).join('\n')).toMatch(/darwin\/x64/);
  });
});

describe('appBundles', () => {
  it('counts the product and not the helper apps packaged inside it', () => {
    const dir = tempDir('mac-helpers-');
    mkdirSync(join(dir, 'howdunnit.app', 'Contents', 'Frameworks', 'howdunnit Helper.app', 'Contents'), {
      recursive: true,
    });
    const bundles = appBundles(dir);
    expect(bundles).toEqual(['howdunnit.app']);
    expect(bundles.some((rel) => rel.includes('Helper'))).toBe(false);
  });
});

describe('macAppProblems', () => {
  it('accepts an app with the model, the licence, the notices and darwin/arm64', () => {
    expect(macAppProblems(appFixture())).toEqual([]);
  });

  it('names a missing model, licence, notices, binding and dylib', () => {
    const problems = macAppProblems(appFixture({ skip: 'models' })).join('\n');
    expect(problems).toMatch(/models/);
    const bare = macAppProblems(appFixture({ skip: 'license' })).join('\n');
    expect(bare).toMatch(/LICENSE\.txt/);
    expect(macAppProblems(appFixture({ skip: 'notices' })).join('\n')).toMatch(/THIRD_PARTY_NOTICES\.txt/);
    expect(macAppProblems(appFixture({ skip: 'binding' })).join('\n')).toMatch(/onnxruntime_binding\.node/);
    expect(macAppProblems(appFixture({ skip: 'dylib' })).join('\n')).toMatch(/libonnxruntime/);
  });

  it('names another platform and a non-arm64 darwin folder', () => {
    const win = appFixture({ extra: 'win32' });
    expect(macAppProblems(win).join('\n')).toMatch(/win32/);
    const intel = appFixture();
    mkdirSync(
      join(
        intel,
        'Contents',
        'Resources',
        'app.asar.unpacked',
        'node_modules',
        'onnxruntime-node',
        'bin',
        'napi-v6',
        'darwin',
        'x64',
      ),
      { recursive: true },
    );
    expect(macAppProblems(intel).join('\n')).toMatch(/darwin\/x64/);
  });
});

describe('mac-package command line', () => {
  const script = fromRoot('scripts/mac-package.mjs');
  const run = (args: string[]): { status: number; stderr: string; stdout: string } => {
    try {
      const stdout = execFileSync(process.execPath, [script, ...args], { encoding: 'utf8', stdio: 'pipe' });
      return { status: 0, stderr: '', stdout };
    } catch (error) {
      const failed = error as { status?: number; stderr?: string; stdout?: string };
      return { status: failed.status ?? 1, stderr: failed.stderr ?? '', stdout: failed.stdout ?? '' };
    }
  };

  it('checks an app directory, and on macOS refuses the stand-in binary', () => {
    const result = run(['--app', appFixture()]);
    // The fixture is not a Mach-O. Off macOS the arch check is skipped. On macOS lipo or file
    // must reject it, and the resources and usage strings must still be accepted.
    if (process.platform === 'darwin') {
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toMatch(/not arm64 only/);
      expect(result.stderr).not.toMatch(/models/);
      expect(result.stderr).not.toMatch(/LICENSE/);
      expect(result.stderr).not.toMatch(/is missing/);
      return;
    }
    expect(result.status, result.stderr).toBe(0);
  });

  it('fails when a usage string is missing and names the key', () => {
    const result = run(['--app', appFixture({ skip: 'mic-key' })]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/NSMicrophoneUsageDescription/);
  });

  it('refuses an unknown flag and a missing --app path', () => {
    expect(parseMacArgs(['--app', 'Foo.app'])).toEqual({ app: 'Foo.app', release: undefined });
    expect(parseMacArgs(['release'])).toEqual({ app: undefined, release: 'release' });
    expect(() => parseMacArgs(['--nope'])).toThrow(/--nope/);
    expect(() => parseMacArgs(['--app'])).toThrow(/--app needs/);
    expect(() => parseMacArgs(['--app', 'Foo.app', 'release'])).toThrow(/not both/);
    const result = run(['--nope']);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/--nope/);
  });
});

const PAID = { paid: true };

const paidPlist = (parts: { id?: string; scheme?: string; downgrades?: string; usage?: boolean } = {}): string => {
  const { id = 'com.howdunnit.app', scheme = 'howdunnit', downgrades = '<true/>', usage: sentences = true } = parts;
  const lines = [`<key>CFBundleIdentifier</key><string>${id}</string>`];
  if (scheme)
    lines.push(
      `<key>CFBundleURLTypes</key><array><dict><key>CFBundleURLSchemes</key><array><string>${scheme}</string></array></dict></array>`,
    );
  if (downgrades) lines.push(`<key>ElectronSquirrelPreventDowngrades</key>${downgrades}`);
  if (sentences)
    for (const [key, value] of Object.entries(usage)) lines.push(`<key>${key}</key><string>${value}</string>`);
  return `<?xml version="1.0"?><plist><dict>${lines.join('')}</dict></plist>`;
};

/** An asar that holds only the header, which is all the checks read. */
function writeAsar(file: string, paths: string[]): void {
  type Node = { files?: Record<string, Node>; size?: number; offset?: string };
  const header: Node = { files: {} };
  for (const path of paths) {
    let at = header;
    const parts = path.split('/');
    for (const [i, part] of parts.entries()) {
      at.files ??= {};
      at = at.files[part] ??= i === parts.length - 1 ? { size: 1, offset: '0' } : { files: {} };
    }
  }
  const bytes = Buffer.from(JSON.stringify(header), 'utf8');
  const aligned = bytes.length + 4 + ((4 - ((bytes.length + 4) % 4)) % 4);
  const headerPickle = Buffer.alloc(4 + aligned);
  headerPickle.writeUInt32LE(aligned, 0);
  headerPickle.writeInt32LE(bytes.length, 4);
  bytes.copy(headerPickle, 8);
  const sizePickle = Buffer.alloc(8);
  sizePickle.writeUInt32LE(4, 0);
  sizePickle.writeUInt32LE(headerPickle.length, 4);
  writeFileSync(file, Buffer.concat([sizePickle, headerPickle]));
}

function paidApp(options: { plist?: string; asar?: string[]; name?: string } = {}): string {
  const free = appFixture();
  const dir = join(free, '..', options.name ?? 'Howdunnit.app');
  renameSync(free, dir);
  writeFileSync(join(dir, 'Contents', 'Info.plist'), options.plist ?? paidPlist());
  writeAsar(
    join(dir, 'Contents', 'Resources', 'app.asar'),
    options.asar ?? ['out-store/main/index.js', 'package.json'],
  );
  return dir;
}

describe('the paid Mac package', () => {
  it('accepts Howdunnit.app with its own id, link scheme and downgrade refusal', () => {
    expect(macAppProblems(paidApp(), PAID)).toEqual([]);
  });

  it.each([
    ["the free app's id", { id: pkg.build.appId }, /CFBundleIdentifier/],
    ['no link scheme', { scheme: '' }, /howdunnit:\/\//],
    ['another link scheme', { scheme: 'howdunnit-dev' }, /howdunnit:\/\//],
    ['downgrades allowed', { downgrades: '<false/>' }, /ElectronSquirrelPreventDowngrades/],
    ['no downgrade setting', { downgrades: '' }, /ElectronSquirrelPreventDowngrades/],
    ['no usage sentences', { usage: false }, /NSMicrophoneUsageDescription/],
  ])('refuses %s', (_what, parts, message) => {
    expect(macAppProblems(paidApp({ plist: paidPlist(parts) }), PAID).join('\n')).toMatch(message);
  });

  it.each([
    ['an out/ folder', ['out-store/main/index.js', 'out/main/index.js'], /app\.asar contains out\//],
    ['no out-store/ build', ['package.json'], /out-store/],
    ['the test build', ['out-store/main/index.js', 'out-store/main/testing/install.js'], /out-store\/main\/testing/],
    ['the repository', ['out-store/main/index.js', 'src/main/index.ts'], /src\//],
  ])('refuses an archive with %s', (_what, asar, message) => {
    expect(macAppProblems(paidApp({ asar }), PAID).join('\n')).toMatch(message);
  });

  it("refuses the free app's bundle name", () => {
    expect(macAppProblems(paidApp({ name: 'howdunnit.app' }), PAID).join('\n')).toMatch(/Howdunnit\.app/);
  });

  it("expects the paid artifacts by name and refuses the free app's", () => {
    expect(artifactProblems(['Howdunnit-0.5.0-arm64.dmg', 'Howdunnit-0.5.0-arm64.zip', 'mac'], PAID)).toEqual([]);
    const free = ['howdunnit-Setup-0.5.0-arm64.dmg', 'howdunnit-Setup-0.5.0-arm64.zip'];
    expect(artifactProblems(free, PAID)).toHaveLength(2);
    const intel = ['Howdunnit-0.5.0-arm64.dmg', 'Howdunnit-0.5.0-arm64.zip', 'Howdunnit-0.5.0-x64.dmg'];
    expect(artifactProblems(intel, PAID).join('\n')).toMatch(/x64\.dmg/);
    expect(artifactProblems(['Howdunnit-0.5.0-arm64.dmg', 'Howdunnit-0.5.0-arm64.zip'])).toHaveLength(2);
  });

  it('reads --paid from the command line', () => {
    expect(parseMacArgs(['--paid', 'release/store-mac'])).toEqual({ release: 'release/store-mac', paid: true });
    expect(parseMacArgs(['--app', 'Howdunnit.app', '--paid'])).toEqual({ app: 'Howdunnit.app', paid: true });
    expect(parseMacArgs(['release'])).not.toHaveProperty('paid');
  });
});

const UNUSED = [
  'NSCameraUsageDescription',
  'NSBluetoothAlwaysUsageDescription',
  'NSBluetoothPeripheralUsageDescription',
];

/** An Info.plist as Electron's own is written: one key and its value a line each, among others that stay. */
const electronPlist = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<plist version="1.0">',
  '  <dict>',
  '    <key>CFBundleName</key>',
  '    <string>Howdunnit</string>',
  '    <key>NSBluetoothAlwaysUsageDescription</key>',
  '    <string>This app needs access to Bluetooth</string>',
  '    <key>NSBluetoothPeripheralUsageDescription</key>',
  '    <string>This app needs access to Bluetooth</string>',
  '    <key>NSCameraUsageDescription</key>',
  '    <string>This app needs access to the camera</string>',
  '    <key>NSMicrophoneUsageDescription</key>',
  '    <string>Hears the room.</string>',
  '  </dict>',
  '</plist>',
  '',
].join('\n');

const stripped = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<plist version="1.0">',
  '  <dict>',
  '    <key>CFBundleName</key>',
  '    <string>Howdunnit</string>',
  '    <key>NSMicrophoneUsageDescription</key>',
  '    <string>Hears the room.</string>',
  '  </dict>',
  '</plist>',
  '',
].join('\n');

/** The main plist and two helpers' of a packed app, all as Electron writes them. */
function packedPlists(appOutDir: string): string[] {
  const app = join(appOutDir, 'Howdunnit.app', 'Contents');
  const dirs = [
    app,
    join(app, 'Frameworks', 'Howdunnit Helper.app', 'Contents'),
    join(app, 'Frameworks', 'Howdunnit Helper (Renderer).app', 'Contents'),
  ];
  return dirs.map((dir) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'Info.plist'), electronPlist);
    return join(dir, 'Info.plist');
  });
}

describe('usage texts for what the app never opens', () => {
  it('takes the camera and Bluetooth keys out of a plist and leaves every other line', () => {
    expect(withoutUnusedUsageKeys(electronPlist)).toBe(stripped);
    expect(withoutUnusedUsageKeys(stripped)).toBe(stripped);
  });

  it('the packager hook takes them out of the Mac app and each helper', async () => {
    const appOutDir = tempDir('mac-pack-');
    const plists = packedPlists(appOutDir);
    const packager = { appInfo: { productFilename: 'Howdunnit' } };
    await afterPack({ electronPlatformName: 'darwin', appOutDir, packager });
    for (const plist of plists) expect(readFileSync(plist, 'utf8'), plist).toBe(stripped);
  });

  it('the packager hook does nothing for another platform', async () => {
    const appOutDir = tempDir('mac-pack-other-');
    const plists = packedPlists(appOutDir);
    await afterPack({
      electronPlatformName: 'win32',
      appOutDir,
      packager: { appInfo: { productFilename: 'Howdunnit' } },
    });
    expect(readFileSync(plists[0]!, 'utf8')).toBe(electronPlist);
  });

  it.each(UNUSED)('the packed-app check fails when a helper still has %s', (key) => {
    const app = appFixture();
    const helper = join(app, 'Contents', 'Frameworks', 'howdunnit Helper.app', 'Contents');
    mkdirSync(helper, { recursive: true });
    writeFileSync(join(helper, 'Info.plist'), `<plist><dict><key>${key}</key><string>x</string></dict></plist>`);
    expect(macAppProblems(app)).toEqual([expect.stringMatching(new RegExp(`Helper\\.app.*${key}`))]);
  });

  it('the packed-app check fails when the main plist still has one', () => {
    const app = appFixture();
    const plist = join(app, 'Contents', 'Info.plist');
    const before = readFileSync(plist, 'utf8');
    writeFileSync(plist, before.replace('<dict>', '<dict><key>NSCameraUsageDescription</key><string>x</string>'));
    expect(macAppProblems(app)).toEqual([expect.stringMatching(/Contents\/Info\.plist.*NSCameraUsageDescription/)]);
  });

  it('the config check fails when the removal hook is not wired', () => {
    const dir = tempDir('mac-config-after-');
    writeFileSync(join(dir, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    const build = goodBuild() as { afterPack?: string };
    delete build.afterPack;
    expect(macConfigProblems(build, dir).join('\n')).toMatch(/afterPack/);
  });
});
