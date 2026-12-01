import { defineConfig } from 'vitest/config';

// The tests of the built app (out/): they run after `npm run build` and fail without it.
export default defineConfig({
  test: {
    include: ['tests/built/**/*.test.ts'],
    environment: 'node',
    // Removes the temp folders a file made through tests/helpers/temp.ts when the file ends.
    setupFiles: ['tests/setup/temp-cleanup.ts'],
  },
});
