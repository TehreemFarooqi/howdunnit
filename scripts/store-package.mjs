// Packs the paid build (HOWDUNNIT_FLAVOUR=store, built into out-store/): an MSIX for the Microsoft Store, or a
// signed Apple silicon disk image and zip for the Mac.
// Usage: npm run dist:store -- [x64] [arm64]   (default x64; output in release/store)
//        npm run dist:store-mac                (on a Mac; arm64 only; output in release/store-mac)
// A release builds and packs the Mac app apart:
//        npm run dist:store-mac -- --build-only   builds out-store/ (on any system; refuses the signing secrets)
//        npm run dist:store-mac -- --pack-only    packs the out-store/ that is there (on a Mac; builds nothing)
//
// The Mac package needs a code-signing certificate (electron-builder looks for "Developer ID Application";
// CSC_NAME picks one). It is notarized when APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER are set.
// HOWDUNNIT_MAC_TEST_SIGNING=1 is for a certificate with no Apple team: the package is for testing only.
// HOWDUNNIT_TEST_COPY=1 makes a copy of the Mac app that a test can drive (it takes a debugger), unpacked in
// release/store-mac-test. It is for testing only, and scripts/check-package.mjs refuses it.
// HOWDUNNIT_UPDATES_URL makes a Mac package that asks another address for updates, also for testing only.
//
// The Windows package identity comes from Partner Center (Product identity page), passed as
// HOWDUNNIT_APPX_IDENTITY (Package/Identity/Name), HOWDUNNIT_APPX_PUBLISHER (Package/Identity/Publisher)
// and HOWDUNNIT_APPX_PUBLISHER_NAME (Package/Properties/PublisherDisplayName).
// The build talks to the production server unless HOWDUNNIT_SERVER_URL says otherwise.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const STORE_OUT = 'out-store';
const MAC_ENTITLEMENTS = 'build/mac-account/entitlements.plist';
const NOTICES = 'THIRD_PARTY_NOTICES.txt';
// What a build leaves in out-store/ and a pack needs.
const BUILT = ['main', 'preload', 'renderer', NOTICES];
const TEST_SIGNING = 'HOWDUNNIT_MAC_TEST_SIGNING';
const TEST_COPY = 'HOWDUNNIT_TEST_COPY';
const UPDATES_URL = 'HOWDUNNIT_UPDATES_URL';
// What only a release has: the certificate file, and what makes electron-builder notarize.
const RELEASE_VARS = ['CSC_LINK', 'APPLE_API_KEY', 'APPLE_ID', 'APPLE_KEYCHAIN_PROFILE'];
// What signs and notarizes a release. The packer reads it in this process; the commands that build the app do not.
const SIGNING_SECRETS = [
  'CSC_LINK',
  'CSC_KEY_PASSWORD',
  'APPLE_API_KEY',
  'APPLE_API_KEY_P8',
  'APPLE_API_KEY_ID',
  'APPLE_API_ISSUER',
  'APPLE_ID',
  'APPLE_APP_SPECIFIC_PASSWORD',
];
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
 * What both paid packages change in a copy of the free app's `build` config.
 * The app's data folder and its key-store item are named after `extraMetadata.name` (Electron's app name), so
 * the paid app gets a name of its own: with the free app's name it would open the free app's projects,
 * settings and keys.
 */
function applyPaidBuild(config, pkg) {
  // The paid app's account traffic must not trust a certificate added through NODE_OPTIONS or NODE_EXTRA_CA_CERTS.
  config.electronFuses = { ...config.electronFuses, enableNodeOptionsEnvironmentVariable: false };
  config.files = config.files.map(toStoreOut);
  config.extraMetadata = {
    name: `${pkg.name}-store`,
    main: `${STORE_OUT}/main/index.js`,
    description: 'Answers about your project, in your meetings.',
  };
  config.protocols = [{ name: 'Howdunnit', schemes: ['howdunnit'] }];
}

/** electron-builder config for the Store MSIX, made from the free app's `build` config. */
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
  applyPaidBuild(config, pkg);
  config.win = { ...config.win, target: ['appx'], files: config.win.files.map(toStoreOut) };
  config.artifactName = 'howdunnit-store-${version}-${arch}.${ext}';
  config.directories = { ...config.directories, output: 'release/store' };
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

/**
 * electron-builder config for the paid Mac package, made from the free app's `build` config. A test copy keeps the
 * inspector fuse on, which Playwright needs, and is written apart from the package.
 */
export function macAccountConfig(build, pkg, { testCopy = false } = {}) {
  const config = JSON.parse(JSON.stringify(build));
  for (const key of ['win', 'linux', 'nsis', 'appx', 'toolsets']) delete config[key];
  applyPaidBuild(config, pkg);
  config.extraResources = config.extraResources.map((item) => ({ ...item, from: toStoreOut(item.from) }));
  config.appId = 'com.howdunnit.app';
  // The bundle's name, Howdunnit.app. Not the data folder's: that is extraMetadata.name.
  config.productName = 'Howdunnit';
  config.artifactName = 'Howdunnit-${version}-${arch}.${ext}';
  config.directories = { ...config.directories, output: 'release/store-mac' };
  config.mac = {
    ...config.mac,
    files: config.mac.files.map(toStoreOut),
    hardenedRuntime: true,
    forceCodeSigning: true,
    entitlements: MAC_ENTITLEMENTS,
    entitlementsInherit: MAC_ENTITLEMENTS,
    // An update to a lower version is refused.
    extendInfo: { ...config.mac.extendInfo, ElectronSquirrelPreventDowngrades: true },
  };
  // With no identity electron-builder looks for a real certificate; the free app's is ad hoc ("-").
  delete config.mac.identity;
  if (testCopy) {
    config.electronFuses.enableNodeCliInspectArguments = true;
    config.directories.output = 'release/store-mac-test';
  }
  return config;
}

/** The archs to pack a Mac app for: arm64, the only one. */
export function macArchs(args) {
  const refused = args.filter((arch) => arch !== 'arm64');
  if (refused.length > 0) throw new Error(`macOS packages are arm64 only; refusing ${refused.join(', ')}.`);
  return ['arm64'];
}

/** Refuses a variable that is for test packages beside anything a release is signed or notarized with. */
function refuseForRelease(env, variable) {
  const release = RELEASE_VARS.find((name) => env[name]);
  if (release) throw new Error(`${variable} is for test packages only and ${release} is set, which is for a release.`);
}

/** Whether a switch for test packages is on. */
function testOnly(env, variable) {
  const value = env[variable];
  if (!value) return false;
  if (value !== '1') throw new Error(`${variable} must be 1 or unset.`);
  refuseForRelease(env, variable);
  return true;
}

/** Whether this Mac pack is signed for testing. */
export function testSigning(env) {
  return testOnly(env, TEST_SIGNING);
}

/** Whether this Mac pack is a test copy, which a test can drive. */
export function testCopy(env) {
  return testOnly(env, TEST_COPY);
}

/** The other update address a Mac pack is built to ask, for a test, or null for the built-in one. */
export function updatesAddress(env) {
  const value = env[UPDATES_URL];
  if (!value) return null;
  refuseForRelease(env, UPDATES_URL);
  return value;
}

/** `env` without the certificate and Apple's keys. */
export function withoutSigningSecrets(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !SIGNING_SECRETS.includes(name)));
}

/**
 * What the command line asks for: the Mac or the Store package, and whether to build, to pack or both. Only the Mac
 * package is built and packed apart, and a build alone takes none of the signing secrets.
 */
export function packSteps(argv, env) {
  const flags = ['--mac', '--build-only', '--pack-only'];
  const [mac, buildOnly, packOnly] = flags.map((flag) => argv.includes(flag));
  if (buildOnly && packOnly) throw new Error('--build-only and --pack-only cannot be given together.');
  if ((buildOnly || packOnly) && !mac) throw new Error('--build-only and --pack-only are for --mac only.');
  const secret = buildOnly && SIGNING_SECRETS.find((name) => env[name] !== undefined);
  if (secret) throw new Error(`${secret} is set, and a build alone is given no signing secret; unset it.`);
  return { mac, build: !packOnly, pack: !buildOnly, archs: argv.filter((arg) => !flags.includes(arg)) };
}

/** The parts of a build that are not in `root`, as paths from it. */
export function missingBuild(root) {
  return BUILT.filter((name) => !existsSync(join(root, STORE_OUT, name))).map((name) => `${STORE_OUT}/${name}`);
}

/** The release entitlements plus what a certificate with no Apple team needs to load Electron's own libraries. */
export function withTestEntitlements(plist) {
  const end = plist.lastIndexOf('</dict>');
  if (end === -1) throw new Error(`${MAC_ENTITLEMENTS} holds no dictionary.`);
  const added = '  <key>com.apple.security.cs.disable-library-validation</key>\n    <true/>\n  ';
  return `${plist.slice(0, end)}${added}${plist.slice(end)}`;
}

async function main(root) {
  const steps = packSteps(process.argv.slice(2), process.env);
  const { mac } = steps;
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  let config;
  let archs;
  let forTesting = false;
  let copy = false;
  let updates = null;
  if (mac) {
    if (steps.pack && process.platform !== 'darwin') throw new Error('A Mac app can be packed only on a Mac.');
    archs = macArchs(steps.archs);
    forTesting = testSigning(process.env);
    copy = testCopy(process.env);
    updates = updatesAddress(process.env);
    config = macAccountConfig(pkg.build, pkg, { testCopy: copy });
  } else {
    // The build reads the variable, so a package for the Store is never made with it set.
    if (process.env[TEST_COPY]) throw new Error(`${TEST_COPY} is for the Mac test copy only; unset it.`);
    archs = steps.archs.length > 0 ? steps.archs : ['x64'];
    config = storeConfig(pkg.build, pkg, process.env);
  }
  if (!steps.build) {
    const missing = missingBuild(root);
    if (missing.length > 0)
      throw new Error(`There is no whole build to pack: ${missing.join(', ')} missing. Build it first (--build-only).`);
  } else {
    const env = { ...withoutSigningSecrets(process.env), HOWDUNNIT_FLAVOUR: 'store', HOWDUNNIT_OUT_DIR: STORE_OUT };
    delete env.ELECTRON_RUN_AS_NODE;
    console.log(`store-package: building for ${env.HOWDUNNIT_SERVER_URL || 'the production server'}`);
    if (mac) console.log(`store-package: updates are asked of ${updates ?? 'the production address'}`);
    // npm_execpath is set under `npm run`; running npm's script through Node avoids a shell.
    const npm = process.env.npm_execpath;
    if (!npm) throw new Error(`Run this through npm: npm run ${mac ? 'dist:store-mac' : 'dist:store'}`);
    const node = (...command) => execFileSync(process.execPath, command, { cwd: root, env, stdio: 'inherit' });
    // The build empties main/ and preload/ but not renderer/, so files of an earlier build would be packed too.
    rmSync(join(root, STORE_OUT), { recursive: true, force: true });
    if (mac) {
      // `npm run build` also writes the notices and grammars into out/, which belongs to the free app.
      node(npm, 'exec', '--', 'electron-vite', 'build');
      node('scripts/notices.mjs', '--out', join(STORE_OUT, NOTICES));
    } else {
      node(npm, 'run', 'build');
    }
  }
  if (!steps.pack) return;
  const { Arch, Platform, build } = await import('electron-builder');
  // A config object passed here is merged into package.json's `build`, arrays joined (the free app's files
  // and resources twice over). A config file replaces it, so the Store config goes in as a file.
  const dir = mkdtempSync(join(tmpdir(), 'howdunnit-store-'));
  const configFile = join(dir, 'electron-builder.json');
  try {
    if (forTesting) {
      const entitlements = join(dir, 'entitlements.plist');
      writeFileSync(entitlements, withTestEntitlements(readFileSync(join(root, MAC_ENTITLEMENTS), 'utf8')));
      config.mac.entitlements = entitlements;
      config.mac.entitlementsInherit = entitlements;
      console.log(`store-package: ${TEST_SIGNING} is set: this package is for testing only, never release it`);
    }
    if (copy)
      console.log(`store-package: ${TEST_COPY} is set: this copy takes a debugger, for testing only, never release it`);
    writeFileSync(configFile, JSON.stringify(config));
    const wanted = archs.map((a) => {
      if (!(a in Arch)) throw new Error(`Unknown arch ${a}; use x64 or arm64.`);
      return Arch[a];
    });
    await build({
      projectDir: root,
      config: configFile,
      // Never upload from here: a CI run on a tag would otherwise publish by itself.
      ...(mac ? { publish: 'never' } : {}),
      targets: mac
        ? Platform.MAC.createTarget(copy ? ['dir'] : ['dmg', 'zip'], ...wanted)
        : Platform.WINDOWS.createTarget(['appx'], ...wanted),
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
