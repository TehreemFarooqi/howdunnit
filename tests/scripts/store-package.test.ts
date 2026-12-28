import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APPX_TILES, UNPLATED_SIZES, storeConfig } from '../../scripts/store-package.mjs';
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
