import { defineConfig } from '@playwright/test';

// Run after `npm run build`: `npm run test:e2e`. Vitest does not pick these files up
// (it only runs tests/**/*.test.ts).
export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.spec.ts',
  timeout: 90_000,
  workers: 1,
  retries: 0,
  reporter: [['list']],
});
