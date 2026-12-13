import { URL, fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: {
        configPath: fileURLToPath(new URL('./wrangler.jsonc', import.meta.url)),
      },
      remoteBindings: false,
      miniflare: {
        outboundService() {
          throw new Error('Unmocked external fetch is forbidden by Miniflare');
        },
      },
    }),
  ],
  resolve: {
    alias: {
      '@switchbot-ai/contracts': fileURLToPath(
        new URL('../../packages/contracts/src/index.ts', import.meta.url),
      ),
      '@switchbot-ai/core': fileURLToPath(
        new URL('../../packages/core/src/index.ts', import.meta.url),
      ),
    },
  },
  test: {
    include: ['apps/worker/test/**/*.test.ts'],
    setupFiles: ['./apps/worker/test/setup.ts'],
    coverage: {
      provider: 'v8',
      include: ['apps/worker/src/**/*.ts'],
      reportsDirectory: 'coverage/integration',
      reporter: ['text', 'json', 'html'],
    },
  },
});
