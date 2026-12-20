import { request } from 'node:http';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CliOAuth } from './oauth-client.js';
export async function temporaryDirectory(prefix: string): Promise<string> {
  return mkdtemp(join(await realpath(tmpdir()), prefix));
}
export const issuer = 'https://worker.example';
export const resource = `${issuer}/mcp`;
export const metadata = {
  issuer,
  authorization_endpoint: `${issuer}/oauth/authorize`,
  token_endpoint: `${issuer}/oauth/token`,
  registration_endpoint: `${issuer}/oauth/register`,
  revocation_endpoint: `${issuer}/oauth/token`,
  response_types_supported: ['code'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'],
};
export const protectedMetadata = {
  resource,
  authorization_servers: [issuer],
  scopes_supported: ['devices:read', 'devices:control'],
};
export const json = (value: unknown, status = 200): Response =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
export function discovery(url: string): Response | undefined {
  if (url.includes('oauth-protected-resource')) return json(protectedMetadata);
  if (url.includes('oauth-authorization-server')) return json(metadata);
  return undefined;
}
export async function seeded(network: typeof fetch) {
  const root = await temporaryDirectory('sb-oauth-test-');
  const oauth = new CliOAuth({
    serverUrl: resource,
    cacheDirectory: root,
    fetch: network,
  });
  await oauth.store.exclusive(async () => {
    await oauth.store.saveClient({ client_id: 'cli', issuer });
    await oauth.store.saveTokens('cli', {
      access_token: 'old-access',
      refresh_token: 'current-cli-refresh',
      token_type: 'Bearer',
      issuer,
    });
  });
  return {
    oauth,
    root,
    cleanup: () => rm(root, { force: true, recursive: true }),
  };
}

/** Explicit test-only egress exception: numeric IPv4 loopback, HTTP, no redirects. */
export async function loopbackRequest(
  input: string | URL,
  init: { method?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number }> {
  const url = new URL(input);
  if (
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    url.username ||
    url.password
  )
    throw new Error('Only numeric loopback test requests are allowed');
  return new Promise((resolve, reject) => {
    const req = request(url, init, (res) => {
      res.resume();
      resolve({ status: res.statusCode ?? 0 });
    });
    req.setTimeout(2000, () =>
      req.destroy(new Error('Loopback test timed out')),
    );
    req.once('error', reject);
    req.end();
  });
}
