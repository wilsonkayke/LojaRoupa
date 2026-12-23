import { randomBytes } from 'node:crypto';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // Ephemeral, per-run signing secret: e2e tests never use the real one.
    env: { AUTH_JWT_SECRET: randomBytes(48).toString('base64url') },
  },
});
