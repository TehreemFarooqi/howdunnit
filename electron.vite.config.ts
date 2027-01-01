import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { resolve } from 'path';
import { PROD_CSP, devCsp } from './src/shared/csp';
import { copyGrammarsPlugin } from './scripts/copy-grammars.mjs';
import { serverOriginFor } from './src/shared/server-origin';
import { updatesUrlFor } from './src/shared/updates-url';

// Dev server only: relax the page policy just enough for Vite (inline refresh
// preamble, HMR websocket). Built pages keep the strict policy untouched.
const devServerCsp = (): Plugin => ({
  name: 'howdunnit-dev-csp',
  apply: 'serve',
  transformIndexHtml: {
    order: 'pre',
    handler: (html: string) => html.replace(PROD_CSP, devCsp()),
  },
});

// Which build this is, fixed when the app is built (see src/shared/flavour.ts).
const flavour = process.env.HOWDUNNIT_FLAVOUR === 'store' ? 'store' : 'github';
const define = { __HOWDUNNIT_FLAVOUR__: JSON.stringify(flavour) };

// A test copy of the paid app (see src/shared/test-copy.ts), which only scripts/store-package.mjs asks for.
const testCopy = flavour === 'store' && process.env.HOWDUNNIT_TEST_COPY === '1';

// The account server's address, fixed at build time: the Store build's default, or the one a staging build names in HOWDUNNIT_SERVER_URL.
// The GitHub build has none. Only the main process uses it.
const mainDefine = {
  ...define,
  __HOWDUNNIT_TEST_COPY__: JSON.stringify(testCopy),
  __HOWDUNNIT_SERVER_ORIGIN__: JSON.stringify(serverOriginFor(flavour, process.env.HOWDUNNIT_SERVER_URL) ?? ''),
  // The paid Mac app's update address (T40).
  __HOWDUNNIT_UPDATES_URL__: JSON.stringify(updatesUrlFor(flavour, process.env.HOWDUNNIT_UPDATES_URL) ?? ''),
};

// Where the build is written. Always out/ (the folder the installer packs) except for the Store build the end-to-end tests launch,
// which tests/e2e/global-setup.ts makes into its own folder so a Store flavour can never be left where the installer reads.
const outRoot = process.env.HOWDUNNIT_OUT_DIR;
if (outRoot !== undefined && !/^[A-Za-z0-9_-]+$/.test(outRoot))
  throw new Error('HOWDUNNIT_OUT_DIR must be a plain folder name (letters, digits, dash, underscore), not a path.');
const outDirOf = (part: string): { outDir?: string } => (outRoot ? { outDir: resolve(__dirname, outRoot, part) } : {});

export default defineConfig({
  main: {
    define: mainDefine,
    plugins: [
      externalizeDepsPlugin(),
      copyGrammarsPlugin(outRoot ? resolve(__dirname, outRoot, 'main', 'grammars') : undefined),
    ],
    build: {
      ...outDirOf('main'),
      rollupOptions: {
        // Rule: a module imported by both test entries would land in out/main/chunks, which ships. Keep every file
        // under tests/e2e/app and tests/built/app used by one entry only; tests/built/packaged-files.test.ts scans the
        // shipped files for test doubles.
        // Five entries: the app, the index worker that services/project/indexer.ts starts from
        // out/main/brain-worker.js, the parse thread the index worker starts from out/main/session-worker.js, and the two
        // test entries built to out/main/testing/: install.js (the end-to-end test doubles from tests/e2e/app, loaded only
        // by src/main/test-loader.ts) and the notes smoke script that tests/built/notes-smoke.test.ts runs.
        // package.json build.files leaves that folder out of the installer.
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          'brain-worker': resolve(__dirname, 'src/main/brain/index-worker.ts'),
          'session-worker': resolve(__dirname, 'src/main/brain/session-worker.ts'),
          'testing/install': resolve(__dirname, 'tests/e2e/app/install.ts'),
          'testing/notes-smoke': resolve(__dirname, 'tests/built/app/notes-smoke.ts'),
        },
      },
    },
  },
  preload: {
    define,
    // A sandboxed preload can only require('electron'). It imports channel names from
    // shared/ipc-channels.ts, which has no imports, so nothing else is left to bundle.
    plugins: [externalizeDepsPlugin()],
    build: outDirOf('preload'),
  },
  renderer: {
    define,
    plugins: [react(), devServerCsp()],
    build: {
      ...outDirOf('renderer'),
      rollupOptions: {
        input: {
          overlay: resolve(__dirname, 'src/renderer/overlay/index.html'),
          app: resolve(__dirname, 'src/renderer/app/index.html'),
          'audio-test': resolve(__dirname, 'src/renderer/audio-test/index.html'),
        },
      },
    },
  },
});
