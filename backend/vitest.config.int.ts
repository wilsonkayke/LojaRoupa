import { defineConfig } from 'vitest/config';

// Integration tests against the local PostgreSQL (DATABASE_URL).
// Every test runs inside a transaction that is always rolled back.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/integration/**/*.int-spec.ts'],
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 20000,
  },
});
