import { SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { ORIGIN, resetAuthority } from './helpers.js';

beforeEach(resetAuthority);
describe('public and protected Worker boundaries', () => {
  it('publishes fixed issuer/resource metadata and both supported scopes without login', async () => {
    const as = await SELF.fetch(
      `${ORIGIN}/.well-known/oauth-authorization-server`,
      { headers: { 'X-Forwarded-Host': 'attacker.invalid' } },
    );
    expect(await as.json()).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/authorize`,
      token_endpoint: `${ORIGIN}/oauth/token`,
    });
    const resource = await SELF.fetch(
      `${ORIGIN}/.well-known/oauth-protected-resource/mcp`,
    );
    expect(await resource.json()).toMatchObject({
      resource: `${ORIGIN}/mcp`,
      scopes_supported: ['devices:read', 'devices:control'],
    });
    expect(resource.headers.get('Cache-Control')).toBe('no-store');
  });
  it.each(['GET', 'POST', 'DELETE'])(
    'protects unauthenticated %s and rejects Google tokens',
    async (method) => {
      expect((await SELF.fetch(`${ORIGIN}/mcp`, { method })).status).toBe(401);
      expect(
        (
          await SELF.fetch(`${ORIGIN}/mcp`, {
            method,
            headers: { Authorization: 'Bearer google-id-token' },
          })
        ).status,
      ).toBe(401);
    },
  );
  it.each([
    'null',
    'https://evil.invalid',
    'https://client.invalid/path',
    'not-an-origin',
  ])('rejects untrusted Origin %s before upstream', async (origin) => {
    expect(
      (await SELF.fetch(`${ORIGIN}/mcp`, { headers: { Origin: origin } }))
        .status,
    ).toBe(403);
  });
  it('allows no Origin and explicitly permitted Origin to reach OAuth validation', async () => {
    for (const headers of [{}, { Origin: 'https://client.invalid' }])
      expect((await SELF.fetch(`${ORIGIN}/mcp`, { headers })).status).toBe(401);
  });
  it('pins incoming URL origin and keeps errors generic', async () => {
    const response = await SELF.fetch(
      'https://attacker.invalid/authorize?secret=PRIVATE_SECRET',
    );
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain('PRIVATE_SECRET');
    expect(response.headers.get('Content-Security-Policy')).toContain(
      "frame-ancestors 'none'",
    );
  });
  it('blocks unmocked external fetch', async () => {
    await expect(
      fetch('https://api.switch-bot.com/v1.1/devices'),
    ).rejects.toThrow('Unmocked');
  });
});
