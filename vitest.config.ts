import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@switchbot-ai/contracts': fileURLToPath(
        new URL('./packages/contracts/src/index.ts', import.meta.url),
      ),
      '@switchbot-ai/switchbot': fileURLToPath(
        new URL('./packages/switchbot/src/index.ts', import.meta.url),
      ),
      '@switchbot-ai/core': fileURLToPath(
        new URL('./packages/core/src/index.ts', import.meta.url),
      ),
    },
  },
  test: {
    environment: 'node',
    include: [
      'packages/**/*.test.ts',
      'apps/cli/**/*.test.ts',
      'scripts/**/*.test.ts',
    ],
    exclude: [
      'apps/worker/**',
      '**/node_modules/**',
      '**/dist/**',
      '**/*.integration.test.ts',
    ],
    setupFiles: ['./scripts/unit-setup.ts'],
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts', 'apps/cli/src/**/*.ts'],
      exclude: ['**/*.test.ts'],
      reportsDirectory: 'coverage/unit',
      reporter: ['text', 'json', 'html'],
    },
  },
});
