import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  APPX_TILES,
  UNPLATED_SIZES,
  macAccountConfig,
  macArchs,
  missingBuild,
  packSteps,
  storeConfig,
  testCopy,
  testSigning,
  updatesAddress,
  withTestEntitlements,
  withoutSigningSecrets,
} from '../../scripts/store-package.mjs';
import pkg from '../../package.json';
import { ROOT } from '../helpers/paths';
import { tempDir } from '../helpers/temp';

const IDENTITY = {
  HOWDUNNIT_APPX_IDENTITY: 'Publisher.Howdunnit',
  HOWDUNNIT_APPX_PUBLISHER: 'CN=00000000-0000-0000-0000-000000000000',
  HOWDUNNIT_APPX_PUBLISHER_NAME: 'Publisher Name',
};

function config() {
  return storeConfig(pkg.build, pkg, IDENTITY);
}

function pngSize(file: string) {
  const png = readFileSync(file);
  expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

describe('storeConfig', () => {
  it.each(Object.keys(IDENTITY))('refuses to pack without %s, which Partner Center issues', (name) => {
    const env: Record<string, string> = { ...IDENTITY };
    delete env[name];
    expect(() => storeConfig(pkg.build, pkg, env)).toThrow(name);
  });

  it('packs one MSIX for Windows with the identity Partner Center issued', () => {
    const c = config();
    expect(c.win.target).toEqual(['appx']);
    expect(c.appx.identityName).toBe('Publisher.Howdunnit');
    expect(c.appx.publisher).toBe('CN=00000000-0000-0000-0000-000000000000');
    expect(c.appx.publisherDisplayName).toBe('Publisher Name');
    expect(c.appx.displayName).toBe('Howdunnit');
  });

  it('declares the howdunnit link, which hands sign-in back to the packaged app', () => {
    expect(config().protocols).toEqual([{ name: 'Howdunnit', schemes: ['howdunnit'] }]);
  });

  it('declares the microphone', () => {
    expect(config().appx.capabilities).toContain('microphone');
  });

  it('keeps its data apart from the free app, whose folder is named after package.json', () => {
    const name: string = config().extraMetadata.name;
    expect(name.toLowerCase()).not.toBe(pkg.name.toLowerCase());
    expect(name.toLowerCase()).not.toBe(pkg.build.productName.toLowerCase());
    expect(config().extraMetadata.productName).toBeUndefined();
  });

  it('describes the Store app, not the own-keys app', () => {
    const description: string = config().extraMetadata.description;
    expect(description).toBeTruthy();
    expect(description).not.toBe(pkg.description);
  });

  it('packs the Store build from out-store and nothing from out', () => {
    const c = config();
    expect(c.extraMetadata.main).toBe('out-store/main/index.js');
    for (const list of [c.files, c.win.files]) {
      expect(list).toContain('out-store/**');
      expect(list.filter((p: string) => /^!?out\//.test(p))).toEqual([]);
    }
  });

  it('names the Windows versions it was tested on, not the packager default', () => {
    const [major, minor, build] = config().appx.maxVersionTested.split('.').map(Number);
    expect([major, minor]).toEqual([10, 0]);
    expect(build).toBeGreaterThanOrEqual(22000);
  });

  it('turns NODE_OPTIONS off in the paid app and leaves it alone in the free one', () => {
    expect(config().electronFuses).toEqual({ ...pkg.build.electronFuses, enableNodeOptionsEnvironmentVariable: false });
    expect(pkg.build.electronFuses).not.toHaveProperty('enableNodeOptionsEnvironmentVariable');
  });

  it('leaves the free app build untouched', () => {
    const before = JSON.stringify(pkg.build);
    config();
    expect(JSON.stringify(pkg.build)).toBe(before);
  });
});

describe('macAccountConfig', () => {
  const mac = () => macAccountConfig(pkg.build, pkg);

  it('is a different app from the free one: its own id, name and data folder', () => {
    const c = mac();
    expect(c.appId).toBe('com.howdunnit.app');
    expect(c.appId).not.toBe(pkg.build.appId);
    expect(c.productName).toBe('Howdunnit');
    expect(c.extraMetadata.name).toBe(config().extraMetadata.name);
    expect(c.extraMetadata.productName).toBeUndefined();
    expect(c.artifactName).toBe('Howdunnit-${version}-${arch}.${ext}');
    expect(c.directories.output).toBe('release/store-mac');
    expect(c.protocols).toEqual([{ name: 'Howdunnit', schemes: ['howdunnit'] }]);
  });

  it('has no part for another system and keeps the pack check', () => {
    for (const key of ['win', 'linux', 'nsis', 'appx']) expect(mac()).not.toHaveProperty(key);
    expect(mac().beforePack).toBe(pkg.build.beforePack);
    // The hook that takes Electron's camera and Bluetooth keys out.
    expect(mac().afterPack).toBe('./scripts/mac-package.mjs');
  });

  it('must be signed, with the hardened runtime, and refuses a lower version as an update', () => {
    const c = mac();
    expect(c.mac).not.toHaveProperty('identity');
    expect(c.mac.hardenedRuntime).toBe(true);
    expect(c.mac.forceCodeSigning).toBe(true);
    expect(c.mac.entitlements).toBe('build/mac-account/entitlements.plist');
    expect(c.mac.entitlementsInherit).toBe('build/mac-account/entitlements.plist');
    expect(c.mac.extendInfo).toEqual({ ...pkg.build.mac.extendInfo, ElectronSquirrelPreventDowngrades: true });
    expect(c.mac.target).toEqual(pkg.build.mac.target);
    expect(c.electronFuses).toEqual(config().electronFuses);
  });

  it('packs nothing from out/', () => {
    const c = mac();
    const paths: string[] = [
      ...c.files,
      ...c.mac.files,
      ...c.extraResources.map((r: { from: string }) => r.from),
      c.extraMetadata.main,
    ];
    expect(paths).toContain('out-store/**');
    expect(paths.filter((p) => /^!?out\//.test(p))).toEqual([]);
  });

  it('leaves the free app build untouched', () => {
    const before = JSON.stringify(pkg.build);
    mac();
    expect(JSON.stringify(pkg.build)).toBe(before);
  });
});

describe('the Mac pack command', () => {
  it('packs arm64 and refuses any other arch', () => {
    expect(macArchs([])).toEqual(['arm64']);
    expect(macArchs(['arm64'])).toEqual(['arm64']);
    expect(() => macArchs(['x64'])).toThrow(/x64/);
    expect(() => macArchs(['arm64', 'universal'])).toThrow(/universal/);
  });

  it('signs for testing only when the variable says so', () => {
    expect(testSigning({})).toBe(false);
    expect(testSigning({ HOWDUNNIT_MAC_TEST_SIGNING: '' })).toBe(false);
    expect(testSigning({ HOWDUNNIT_MAC_TEST_SIGNING: '1' })).toBe(true);
    expect(() => testSigning({ HOWDUNNIT_MAC_TEST_SIGNING: 'true' })).toThrow(/HOWDUNNIT_MAC_TEST_SIGNING/);
  });

  it.each(['CSC_LINK', 'APPLE_API_KEY', 'APPLE_ID', 'APPLE_KEYCHAIN_PROFILE'])(
    'refuses test signing beside %s, which is for a release',
    (name) => {
      expect(() => testSigning({ HOWDUNNIT_MAC_TEST_SIGNING: '1', [name]: 'x' })).toThrow(name);
      expect(testSigning({ [name]: 'x' })).toBe(false);
    },
  );

  it('adds library loading, and nothing else, to the entitlements of a test package', () => {
    const release = '<plist version="1.0">\n  <dict>\n    <key>a.b.c</key>\n    <true/>\n  </dict>\n</plist>\n';
    const keys = (text: string) => [...text.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((m) => m[1]);
    expect(keys(withTestEntitlements(release))).toEqual(['a.b.c', 'com.apple.security.cs.disable-library-validation']);
    expect(withTestEntitlements(release)).toMatch(/<\/dict>\s*<\/plist>\s*$/);
  });
});

describe('building and packing the paid Mac app apart', () => {
  it('does both unless a flag names one', () => {
    expect(packSteps(['--mac'], {})).toEqual({ mac: true, build: true, pack: true, archs: [] });
    expect(packSteps(['x64', 'arm64'], {})).toEqual({ mac: false, build: true, pack: true, archs: ['x64', 'arm64'] });
    expect(packSteps(['--mac', '--build-only'], {})).toEqual({ mac: true, build: true, pack: false, archs: [] });
    expect(packSteps(['--mac', '--pack-only', 'arm64'], {})).toEqual({
      mac: true,
      build: false,
      pack: true,
      archs: ['arm64'],
    });
  });

  it('refuses both flags at once, and either without --mac', () => {
    expect(() => packSteps(['--mac', '--build-only', '--pack-only'], {})).toThrow('--pack-only');
    expect(() => packSteps(['--build-only'], {})).toThrow('--mac');
    expect(() => packSteps(['--pack-only'], {})).toThrow('--mac');
  });

  it.each([
    'CSC_LINK',
    'CSC_KEY_PASSWORD',
    'APPLE_API_KEY',
    'APPLE_API_KEY_P8',
    'APPLE_API_KEY_ID',
    'APPLE_API_ISSUER',
    'APPLE_ID',
    'APPLE_APP_SPECIFIC_PASSWORD',
  ])('refuses to build alone where %s is set, without saying its value', (name) => {
    const build = () => packSteps(['--mac', '--build-only'], { [name]: 'the-value' });
    expect(build).toThrow(name);
    expect(build).not.toThrow('the-value');
    expect(packSteps(['--mac', '--pack-only'], { [name]: 'the-value' }).pack).toBe(true);
  });

  it('names what a build to pack is missing', () => {
    const root = tempDir('pack-only-');
    const all = ['out-store/main', 'out-store/preload', 'out-store/renderer', 'out-store/THIRD_PARTY_NOTICES.txt'];
    expect(missingBuild(root)).toEqual(all);
    for (const dir of all.slice(0, 3)) mkdirSync(join(root, dir), { recursive: true });
    expect(missingBuild(root)).toEqual(['out-store/THIRD_PARTY_NOTICES.txt']);
    writeFileSync(join(root, 'out-store', 'THIRD_PARTY_NOTICES.txt'), 'notices');
    expect(missingBuild(root)).toEqual([]);
  });
});

describe('the test copy of the paid Mac app', () => {
  it('is made only when the variable says so', () => {
    expect(testCopy({})).toBe(false);
    expect(testCopy({ HOWDUNNIT_TEST_COPY: '' })).toBe(false);
    expect(testCopy({ HOWDUNNIT_TEST_COPY: '1' })).toBe(true);
    expect(() => testCopy({ HOWDUNNIT_TEST_COPY: 'true' })).toThrow(/HOWDUNNIT_TEST_COPY/);
  });

  it.each(['CSC_LINK', 'APPLE_API_KEY', 'APPLE_ID', 'APPLE_KEYCHAIN_PROFILE'])(
    'is refused beside %s, which is for a release',
    (name) => {
      expect(() => testCopy({ HOWDUNNIT_TEST_COPY: '1', [name]: 'x' })).toThrow(name);
      expect(testCopy({ [name]: 'x' })).toBe(false);
    },
  );

  it('keeps the inspector fuse on, is written apart from the paid app, and changes nothing else', () => {
    const paid = macAccountConfig(pkg.build, pkg);
    const copy = macAccountConfig(pkg.build, pkg, { testCopy: true });
    expect(paid.electronFuses.enableNodeCliInspectArguments).toBe(false);
    expect(copy.electronFuses.enableNodeCliInspectArguments).toBe(true);
    expect(copy.directories.output).toBe('release/store-mac-test');
    expect({ ...copy, electronFuses: paid.electronFuses, directories: paid.directories }).toEqual(paid);
  });
});

describe('the update address of a Mac pack', () => {
  const address = 'http://127.0.0.1:47824/releases.json';

  it('is the built-in one unless the variable names another', () => {
    expect(updatesAddress({})).toBeNull();
    expect(updatesAddress({ HOWDUNNIT_UPDATES_URL: '' })).toBeNull();
    expect(updatesAddress({ HOWDUNNIT_UPDATES_URL: address })).toBe(address);
  });

  it.each(['CSC_LINK', 'APPLE_API_KEY', 'APPLE_ID', 'APPLE_KEYCHAIN_PROFILE'])(
    'refuses another address beside %s, which is for a release',
    (name) => {
      expect(() => updatesAddress({ HOWDUNNIT_UPDATES_URL: address, [name]: 'x' })).toThrow(name);
      expect(updatesAddress({ [name]: 'x' })).toBeNull();
    },
  );
});

describe('tile images', () => {
  it.each(Object.entries(APPX_TILES))('build/appx/%s is a PNG of its manifest size', (name, size) => {
    expect(pngSize(join(ROOT, 'build', 'appx', name))).toEqual(size);
  });
});

describe('unplated icons', () => {
  // Without these Windows draws the small icon on a plate of the user's accent colour, which shows in its round corners.
  it.each(UNPLATED_SIZES.flatMap((size) => ['unplated', 'lightunplated'].map((form) => [size, form] as const)))(
    'Square44x44Logo at %ipx, %s, is a PNG of that size',
    (size, form) => {
      const file = join(ROOT, 'build', 'appx', `Square44x44Logo.targetsize-${size}_altform-${form}.png`);
      expect(pngSize(file)).toEqual({ width: size, height: size });
    },
  );
});

describe('withoutSigningSecrets', () => {
  it("leaves the certificate and Apple's keys out of what the build commands are given, and keeps the rest", () => {
    const secrets = [
      'CSC_LINK',
      'CSC_KEY_PASSWORD',
      'APPLE_API_KEY',
      'APPLE_API_KEY_P8',
      'APPLE_API_KEY_ID',
      'APPLE_API_ISSUER',
      'APPLE_ID',
      'APPLE_APP_SPECIFIC_PASSWORD',
    ];
    const env = { PATH: '/bin', HOWDUNNIT_FLAVOUR: 'store', ...Object.fromEntries(secrets.map((name) => [name, 'x'])) };
    expect(withoutSigningSecrets(env)).toEqual({ PATH: '/bin', HOWDUNNIT_FLAVOUR: 'store' });
    // The packer, in this process, still has them.
    expect(env).toHaveProperty('CSC_LINK');
  });
});
