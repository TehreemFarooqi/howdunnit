// Packs the Store build (HOWDUNNIT_FLAVOUR=store, built into out-store/) as an MSIX for the Microsoft Store.
// Usage: npm run dist:store -- [x64] [arm64]   (default x64; output in release/store)
// The package identity comes from Partner Center (Product identity page), passed as
// HOWDUNNIT_APPX_IDENTITY (Package/Identity/Name), HOWDUNNIT_APPX_PUBLISHER (Package/Identity/Publisher)
// and HOWDUNNIT_APPX_PUBLISHER_NAME (Package/Properties/PublisherDisplayName).
// The build talks to the production server unless HOWDUNNIT_SERVER_URL says otherwise.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const STORE_OUT = 'out-store';
const IDENTITY_VARS = {
  identityName: 'HOWDUNNIT_APPX_IDENTITY',
  publisher: 'HOWDUNNIT_APPX_PUBLISHER',
  publisherDisplayName: 'HOWDUNNIT_APPX_PUBLISHER_NAME',
};

/** The tile images the MSIX manifest names (build/appx/), at their scale-100 size. */
export const APPX_TILES = {
  'StoreLogo.png': { width: 50, height: 50 },
  'Square44x44Logo.png': { width: 44, height: 44 },
  'Square150x150Logo.png': { width: 150, height: 150 },
  'Wide310x150Logo.png': { width: 310, height: 150 },
};

/**
 * Sizes of the small app icon in its unplated forms (Square44x44Logo.targetsize-N_altform-unplated.png and
 * -lightunplated). Windows draws those as they are; without them it puts the icon on a plate of the user's accent
 * colour, which shows in the icon's round corners.
 */
export const UNPLATED_SIZES = [16, 24, 32, 48, 256];

const toStoreOut = (pattern) => pattern.replace(/^(!?)out\//, `$1${STORE_OUT}/`);

/**
 * electron-builder config for the Store MSIX, made from the free app's `build` config.
 * The app's data folder is named after `extraMetadata.name` (Electron's app name), so the Store app gets a
 * name of its own: with the free app's name it would open the free app's projects, settings and keys.
 */
export function storeConfig(build, pkg, env) {
  const identity = {};
  for (const [key, name] of Object.entries(IDENTITY_VARS)) {
    const value = env[name]?.trim();
    if (!value) throw new Error(`${name} is not set. Copy it from Partner Center > Product identity.`);
    identity[key] = value;
  }
  const config = JSON.parse(JSON.stringify(build));
  delete config.mac;
  delete config.dmg;
  delete config.linux;
  delete config.nsis;
  // The paid app's account traffic must not trust a certificate added through NODE_OPTIONS or NODE_EXTRA_CA_CERTS.
  config.electronFuses = { ...config.electronFuses, enableNodeOptionsEnvironmentVariable: false };
  config.files = config.files.map(toStoreOut);
  config.win = { ...config.win, target: ['appx'], files: config.win.files.map(toStoreOut) };
  config.artifactName = 'howdunnit-store-${version}-${arch}.${ext}';
  config.directories = { ...config.directories, output: 'release/store' };
  config.extraMetadata = {
    name: `${pkg.name}-store`,
    main: `${STORE_OUT}/main/index.js`,
    description: 'Answers about your project, in your meetings.',
  };
  config.protocols = [{ name: 'Howdunnit', schemes: ['howdunnit'] }];
  config.appx = {
    ...identity,
    applicationId: 'Howdunnit',
    displayName: 'Howdunnit',
    backgroundColor: 'transparent',
    languages: ['en-US'],
    capabilities: ['microphone'],
    minVersion: '10.0.17763.0',
    maxVersionTested: '10.0.26100.0',
  };
  return config;
}

async function main(root) {
  const archs = process.argv.slice(2);
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const config = storeConfig(pkg.build, pkg, process.env);
  const env = { ...process.env, HOWDUNNIT_FLAVOUR: 'store', HOWDUNNIT_OUT_DIR: STORE_OUT };
  delete env.ELECTRON_RUN_AS_NODE;
  console.log(`store-package: building for ${env.HOWDUNNIT_SERVER_URL || 'the production server'}`);
  // npm_execpath is set under `npm run`; running npm's script through Node avoids a shell.
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error('Run this through npm: npm run dist:store');
  execFileSync(process.execPath, [npm, 'run', 'build'], { cwd: root, env, stdio: 'inherit' });
  const { Arch, Platform, build } = await import('electron-builder');
  const wanted = archs.length > 0 ? archs : ['x64'];
  // A config object passed here is merged into package.json's `build`, arrays joined (the free app's files
  // and resources twice over). A config file replaces it, so the Store config goes in as a file.
  const dir = mkdtempSync(join(tmpdir(), 'howdunnit-store-'));
  const configFile = join(dir, 'electron-builder.json');
  writeFileSync(configFile, JSON.stringify(config));
  try {
    await build({
      projectDir: root,
      config: configFile,
      targets: Platform.WINDOWS.createTarget(
        ['appx'],
        ...wanted.map((a) => {
          if (!(a in Arch)) throw new Error(`Unknown arch ${a}; use x64 or arm64.`);
          return Arch[a];
        }),
      ),
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(join(dirname(fileURLToPath(import.meta.url)), '..')).catch((e) => {
    console.error('store-package failed:', e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });
}
