import { defineConfig } from 'vitest/config';

// Real concurrency against an ISOLATED database (STOCK_TEST_DATABASE_URL):
// independent connections, real commits. Never the main database (guard in the suite).
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/concurrency/**/*.concurrency-spec.ts'],
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
