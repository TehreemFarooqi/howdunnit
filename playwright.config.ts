import { defineConfig } from '@playwright/test';

// Run after `npm run build`: `npm run test:e2e`. Vitest does not pick these files up
// (it only runs tests/**/*.test.ts).
export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.spec.ts',
  // Builds the Store flavour into out-store/, beside out/ and never in it.
  globalSetup: './tests/e2e/global-setup.ts',
  timeout: 90_000,
  workers: 1,
  retries: 0,
  reporter: [['list']],
});
