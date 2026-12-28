import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  APPX_TILES,
  UNPLATED_SIZES,
  macAccountConfig,
  macArchs,
  storeConfig,
  testSigning,
  withTestEntitlements,
} from '../../scripts/store-package.mjs';
import pkg from '../../package.json';
import { ROOT } from '../helpers/paths';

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

  it.each(['APPLE_API_KEY', 'APPLE_ID', 'APPLE_KEYCHAIN_PROFILE'])(
    'refuses test signing beside %s, which notarizes a release',
    (name) => {
      expect(() => testSigning({ HOWDUNNIT_MAC_TEST_SIGNING: '1', [name]: 'x' })).toThrow(name);
      expect(testSigning({ [name]: 'x' })).toBe(false);
    },
  );

  it('grants a release the microphone and JIT only, and a test package library loading besides', () => {
    const release = readFileSync(join(ROOT, 'build', 'mac-account', 'entitlements.plist'), 'utf8');
    const keys = (text: string) => [...text.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((m) => m[1]);
    const granted = ['com.apple.security.cs.allow-jit', 'com.apple.security.device.audio-input'];
    expect(keys(release)).toEqual(granted);
    expect(keys(withTestEntitlements(release))).toEqual([
      ...granted,
      'com.apple.security.cs.disable-library-validation',
    ]);
  });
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
