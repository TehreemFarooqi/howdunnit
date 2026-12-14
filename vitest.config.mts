import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  // The GitHub build; src/shared/flavour.ts reads this constant.
  define: { __HOWDUNNIT_FLAVOUR__: JSON.stringify('github') },
  test: {
    include: ['tests/**/*.test.ts'],
    // The tests of the built app need out/: npm run test:built runs them after the build.
    exclude: [...configDefaults.exclude, 'tests/built/**'],
    environment: 'node',
    // Many tests build a real index on disk or start git. A hosted Windows runner can stall such a test for several seconds, and no test here measures speed.
    testTimeout: 20_000,
    // Removes the temp folders a file made through tests/helpers/temp.ts when the file ends.
    setupFiles: ['tests/setup/temp-cleanup.ts'],
  },
});
