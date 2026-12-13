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
        bindings: {
          GOOGLE_CLIENT_ID: 'google-client',
          GOOGLE_CLIENT_SECRET: 'google-secret',
          OWNER_ISSUER: 'https://accounts.google.com',
          OWNER_SUB: 'owner-sub',
          SWITCHBOT_TOKEN: 'dummy-token',
          SWITCHBOT_SECRET: 'dummy-secret',
          ALLOWED_ORIGINS: '["https://client.invalid"]',
          DEVICE_CONFIG: JSON.stringify({
            devices: [
              { kind: 'hub3', alias: 'climate', deviceId: 'PRIVATE_HUB' },
              {
                kind: 'ir-light',
                alias: 'light',
                deviceId: 'PRIVATE_IR',
                hubAlias: 'climate',
                dedicatedOffConfirmed: true,
              },
            ],
          }),
        },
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
      '@switchbot-ai/switchbot': fileURLToPath(
        new URL('../../packages/switchbot/src/index.ts', import.meta.url),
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
