import { randomBytes } from 'node:crypto';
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
    // Ephemeral, per-run signing secret: tests never use the real one.
    env: { AUTH_JWT_SECRET: randomBytes(48).toString('base64url') },
  },
});
