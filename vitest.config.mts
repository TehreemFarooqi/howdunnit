import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // The tests of the built app need out/: npm run test:built runs them after the build.
    exclude: [...configDefaults.exclude, 'tests/built/**'],
    environment: 'node',
    // Removes the temp folders a file made through tests/helpers/temp.ts when the file ends.
    setupFiles: ['tests/setup/temp-cleanup.ts'],
  },
});
