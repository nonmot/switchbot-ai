import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  auth,
  discoverOAuthServerInfo,
  exchangeAuthorization,
  refreshAuthorization,
} from '@modelcontextprotocol/sdk/client/auth.js';
import type {
  OAuthClientProvider,
  OAuthDiscoveryState,
} from '@modelcontextprotocol/sdk/client/auth.js';
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
  AuthorizationServerMetadata,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import { TokenStore } from './token-store.js';

/** Buffers finite OAuth/MCP responses under one deadline and decoded-byte budget. */
export async function boundedFetch(
  input: Parameters<typeof fetch>[0],
  init: RequestInit | undefined,
  network: typeof fetch = fetch,
  timeoutMs = 15_000,
  maxBytes = 1_048_576,
): Promise<Response> {
  const controller = new AbortController();
  const upstream =
    init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const signal = upstream
    ? AbortSignal.any([upstream, controller.signal])
    : controller.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('Network deadline exceeded'));
    }, timeoutMs);
  });
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    return await Promise.race([
      deadline,
      (async () => {
        const response = await network(input, {
          ...init,
          signal,
          redirect: 'error',
        });
        const expected = input instanceof Request ? input.url : String(input);
        if (
          response.redirected ||
          (response.status >= 300 && response.status < 400) ||
          (response.url && response.url !== expected)
        )
          throw new Error('Redirect or endpoint change refused');
        if (Number(response.headers.get('content-length') ?? 0) > maxBytes)
          throw new Error('Response too large');
        const chunks: Uint8Array[] = [];
        let length = 0;
        reader = response.body?.getReader();
        if (reader)
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            length += value.byteLength;
            if (length > maxBytes) throw new Error('Response too large');
            chunks.push(value);
          }
        const body = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) {
          body.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return new Response(
          [204, 205, 304].includes(response.status) ? null : body,
          {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          },
        );
      })(),
    ]);
  } finally {
    clearTimeout(timer);
    controller.abort();
    void reader?.cancel().catch(() => undefined);
  }
}

export function canonicalResource(value: string): URL {
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/mcp'
  ) {
    throw new Error(
      'Worker URL must be HTTPS with exact /mcp path and no credentials, query or fragment',
    );
  }
  return url;
}
export class WorkerPolicy {
  readonly resource: URL;
  readonly issuer: string;
  private endpoints = new Set<string>();
  private endpointBinding?: string;
  constructor(
    value: string,
    private readonly network: typeof fetch = fetch,
  ) {
    this.resource = canonicalResource(value);
    this.issuer = this.resource.origin;
  }
  endpoint(value: string): URL {
    const url = new URL(value);
    if (
      url.origin !== this.issuer ||
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error('Untrusted OAuth endpoint');
    return url;
  }
  validateDiscovery(state: OAuthDiscoveryState): void {
    if (
      state.authorizationServerUrl !== this.issuer ||
      state.resourceMetadata?.resource !== this.resource.href ||
      state.resourceMetadata.authorization_servers?.length !== 1 ||
      state.resourceMetadata.authorization_servers[0] !== this.issuer
    )
      throw new Error('OAuth resource/issuer mismatch');
    if (state.resourceMetadataUrl) this.endpoint(state.resourceMetadataUrl);
    const metadata = state.authorizationServerMetadata;
    if (!metadata || metadata.issuer !== this.issuer)
      throw new Error('OAuth issuer mismatch');
    const endpoints = new Set<string>();
    const binding: Array<[string, string]> = [];
    for (const key of [
      'authorization_endpoint',
      'token_endpoint',
      'registration_endpoint',
      'revocation_endpoint',
    ] as const) {
      const value = (metadata as unknown as Record<string, unknown>)[key];
      if (typeof value !== 'string') throw new Error(`Missing OAuth ${key}`);
      endpoints.add(this.endpoint(value).href);
      binding.push([key, value]);
    }
    if (
      this.endpointBinding &&
      this.endpointBinding !== JSON.stringify(binding)
    )
      throw new Error('OAuth endpoints changed during operation');
    this.endpointBinding = JSON.stringify(binding);
    this.endpoints = endpoints;
  }
  readonly fetch: typeof fetch = async (input, init) => {
    const url = this.endpoint(
      input instanceof Request ? input.url : String(input),
    );
    const discovery = url.pathname.startsWith('/.well-known/');
    if (
      url.href !== this.resource.href &&
      !discovery &&
      !this.endpoints.has(url.href)
    )
      throw new Error('Unexpected Worker endpoint');
    const response = await boundedFetch(input, init, this.network);
    if (
      response.redirected ||
      (response.status >= 300 && response.status < 400) ||
      (response.url && response.url !== url.href)
    )
      throw new Error('Redirect or endpoint change refused');
    return response;
  };
  async discover(): Promise<OAuthDiscoveryState> {
    // Discovery contains no credentials; fetch confines every candidate to this Worker.
    const state = await discoverOAuthServerInfo(this.resource, {
      fetchFn: this.fetch,
    });
    this.validateDiscovery(state);
    return state;
  }
}

export async function openBrowser(
  url: URL,
  print: (message: string) => void = console.error,
): Promise<void> {
  print(`Open this URL to continue login: ${url.href}`);
  const command =
    process.platform === 'darwin'
      ? 'open'
      : process.platform === 'linux'
        ? 'xdg-open'
        : undefined;
  if (!command) return;
  await new Promise<void>((resolve) => {
    const child = spawn(command, [url.href], {
      shell: false,
      stdio: 'ignore',
      detached: true,
    });
    child.once('error', () => resolve());
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}
export interface LoopbackLogin {
  redirectUrl: string;
  state: string;
  code: Promise<string>;
  close(): Promise<void>;
}
export async function loopbackLogin(
  timeoutMs = 120_000,
  port = 0,
): Promise<LoopbackLogin> {
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error('Invalid loopback port');
  const state = randomBytes(32).toString('base64url');
  let resolveCode!: (code: string) => void;
  let rejectCode!: (error: Error) => void;
  const code = new Promise<string>((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });
  // Install a rejection handler immediately; browser setup may fail before the caller awaits code.
  void code.catch(() => undefined);
  let redirectUrl = '';
  let completed = false;
  const server = createServer((request, response) => {
    let url: URL;
    try {
      url = new URL(request.url ?? '/', redirectUrl);
    } catch {
      response.writeHead(400).end('Invalid callback');
      return;
    }
    const valid =
      request.method === 'GET' &&
      request.headers.host === new URL(redirectUrl).host &&
      url.origin === new URL(redirectUrl).origin &&
      url.pathname === '/callback' &&
      !url.hash &&
      url.searchParams.getAll('state').length === 1 &&
      url.searchParams.get('state') === state &&
      ((url.searchParams.getAll('code').length === 1 &&
        !!url.searchParams.get('code') &&
        !url.searchParams.has('error')) ||
        (url.searchParams.getAll('error').length === 1 &&
          !url.searchParams.has('code')));
    if (!valid || completed) {
      response.writeHead(400).end('Invalid callback');
      return;
    }
    completed = true;
    response
      .writeHead(200, {
        'content-type': 'text/plain',
        'cache-control': 'no-store',
      })
      .end('Login callback received. You may close this window.');
    if (url.searchParams.has('error'))
      rejectCode(new Error('Authorization declined'));
    else resolveCode(url.searchParams.get('code')!);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Loopback bind failed');
  redirectUrl = `http://127.0.0.1:${address.port}/callback`;
  const timer = setTimeout(() => {
    rejectCode(new Error('Login timed out'));
    server.close();
    server.closeAllConnections();
  }, timeoutMs);
  return {
    redirectUrl,
    state,
    code,
    close: async () => {
      clearTimeout(timer);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

class CliProvider implements OAuthClientProvider {
  private verifier?: string;
  constructor(
    readonly store: TokenStore,
    readonly policy: WorkerPolicy,
    readonly callback: LoopbackLogin,
    private readonly discovery: OAuthDiscoveryState,
    private readonly browser: (url: URL) => Promise<void>,
  ) {}
  get redirectUrl() {
    return this.callback.redirectUrl;
  }
  get clientMetadata() {
    return {
      client_name: 'SwitchBot CLI',
      redirect_uris: [this.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: 'devices:read devices:control',
    };
  }
  state() {
    return this.callback.state;
  }
  clientInformation() {
    return this.store.client();
  }
  saveClientInformation(client: OAuthClientInformationMixed) {
    return this.store.saveClient(client);
  }
  async tokens() {
    const client = await this.store.client();
    return client ? this.store.tokens(client.client_id) : undefined;
  }
  async saveTokens(tokens: OAuthTokens) {
    const client = await this.store.client();
    if (!client) throw new LoginRequiredError('Login required');
    await this.store.saveTokens(client.client_id, tokens);
  }
  async redirectToAuthorization(url: URL) {
    this.policy.endpoint(url.origin + url.pathname);
    await this.browser(url);
  }
  saveCodeVerifier(value: string) {
    this.verifier = value;
  }
  codeVerifier() {
    if (!this.verifier) throw new Error('No pending PKCE verifier');
    return this.verifier;
  }
  async validateResourceURL(_url: string | URL, resource?: string) {
    if (resource !== this.policy.resource.href)
      throw new Error('Resource mismatch');
    return this.policy.resource;
  }
  discoveryState() {
    return this.discovery;
  }
  saveDiscoveryState(state: OAuthDiscoveryState) {
    this.policy.validateDiscovery(state);
  }
}

export class LoginRequiredError extends Error {}
export class RemoteRevocationUnconfirmedError extends Error {}

export interface ConnectionOptions {
  serverUrl: string;
  cacheDirectory: string;
  fetch?: typeof fetch;
}
export class CliOAuth {
  readonly policy: WorkerPolicy;
  readonly store: TokenStore;
  constructor(options: ConnectionOptions) {
    this.policy = new WorkerPolicy(options.serverUrl, options.fetch);
    this.store = new TokenStore(
      options.cacheDirectory,
      this.policy.resource.href,
      this.policy.issuer,
    );
  }
  async login(browser = openBrowser): Promise<void> {
    await this.store.exclusive(async () => {
      const discovery = await this.policy.discover();
      const callback = await loopbackLogin();
      try {
        // A loopback port is ephemeral, so DCR metadata must match this login's redirect URI.
        // Register a new public client for each explicit login; no other AI grant is touched.
        const provider = new CliProvider(
          this.store,
          this.policy,
          callback,
          discovery,
          browser,
        );
        provider.clientInformation = async () => undefined;
        provider.tokens = async () => undefined;
        if (
          (await auth(provider, {
            serverUrl: this.policy.resource,
            scope: 'devices:read devices:control',
            fetchFn: this.policy.fetch,
          })) !== 'REDIRECT'
        )
          throw new Error('Expected interactive login');
        const code = await callback.code;
        const client = await this.store.client();
        if (!client) throw new Error('Client registration missing');
        // Direct SDK exchange avoids auth() retrying an already-consumed code after invalid_grant.
        const tokens = await exchangeAuthorization(this.policy.issuer, {
          metadata: discovery.authorizationServerMetadata!,
          clientInformation: client,
          authorizationCode: code,
          codeVerifier: provider.codeVerifier(),
          redirectUri: callback.redirectUrl,
          resource: this.policy.resource,
          fetchFn: this.policy.fetch,
        });
        await provider.saveTokens({ ...tokens, issuer: this.policy.issuer });
      } finally {
        await callback.close();
      }
    });
  }
  /** Holds the lock through refresh and use, so concurrent CLI processes cannot invalidate an in-use token. */
  async authorized<T>(
    operation: (accessToken: string) => Promise<T>,
  ): Promise<T> {
    return this.store.exclusive(async () => {
      const client = await this.store.client();
      if (!client) throw new LoginRequiredError('Login required');
      const saved = await this.store.tokens(client.client_id);
      if (!saved?.refresh_token) throw new LoginRequiredError('Login required');
      const discovery = await this.policy.discover();
      // Durable deletion is a refresh intent journal: crashes and ambiguous responses require login.
      await this.store.clearTokens(client.client_id);
      let tokens: OAuthTokens;
      try {
        tokens = await refreshAuthorization(this.policy.issuer, {
          metadata: discovery.authorizationServerMetadata!,
          clientInformation: client,
          refreshToken: saved.refresh_token,
          resource: this.policy.resource,
          fetchFn: this.policy.fetch,
        });
        if (
          !tokens.refresh_token ||
          tokens.refresh_token === saved.refresh_token
        )
          throw new Error('Rotating refresh token missing');
        await this.store.saveTokens(client.client_id, {
          ...tokens,
          issuer: this.policy.issuer,
        });
      } catch {
        throw new LoginRequiredError(
          'Refresh failed or response uncertain; credentials cleared. Login required.',
        );
      }
      return operation(tokens.access_token);
    });
  }
  async logout(): Promise<void> {
    await this.store.exclusive(async () => {
      const client = await this.store.client();
      if (!client) return;
      const tokens = await this.store.tokens(client.client_id);
      if (!tokens?.refresh_token) return;
      try {
        const discovery = await this.policy.discover();
        const metadata =
          discovery.authorizationServerMetadata as AuthorizationServerMetadata & {
            revocation_endpoint: string;
          };
        const response = await this.policy.fetch(metadata.revocation_endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            token: tokens.refresh_token,
            token_type_hint: 'refresh_token',
            client_id: client.client_id,
          }),
        });
        if (!response.ok) throw new Error('Revocation refused');
        await this.store.clearTokens(client.client_id);
      } catch {
        throw new RemoteRevocationUnconfirmedError(
          'Remote revocation unconfirmed; local credentials retained. Retry logout.',
        );
      }
    });
  }
}
