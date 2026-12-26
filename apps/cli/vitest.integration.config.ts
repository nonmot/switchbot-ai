import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@switchbot-ai/contracts': fileURLToPath(
        new URL('../../packages/contracts/src/index.ts', import.meta.url),
      ),
      '@switchbot-ai/core': fileURLToPath(
        new URL('../../packages/core/src/index.ts', import.meta.url),
      ),
      '@switchbot-ai/switchbot': fileURLToPath(
        new URL('../../packages/switchbot/src/index.ts', import.meta.url),
      ),
    },
  },
  test: {
    environment: 'node',
    include: ['apps/cli/test/**/*.integration.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: ['apps/cli/src/**/*.ts'],
      exclude: ['**/*.test.ts', '**/test-helpers.ts'],
      reportsDirectory: 'coverage/cli-integration',
      reporter: ['text', 'json', 'html'],
    },
  },
});
