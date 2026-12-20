import { DurableObject } from 'cloudflare:workers';
import {
  GrantType,
  OAuthError,
  OAuthAuthorizationServer,
  OAuthResourceServer,
} from '@cloudflare/workers-oauth-provider';
import type { Env, RequestEnv } from './env.js';
import { SqliteKV } from './sqlite-kv.js';
import { providerStorage } from './provider-storage.js';
import { createBrowserApp } from './browser.js';
import { createMcpHandler } from './mcp.js';
import { SerialQueue } from './queue.js';
import {
  ACCESS_TTL,
  boundedRequest,
  clientAllowed,
  errorResponse,
  isOwner,
  MARKER_TTL,
  publicOrigin,
  REFRESH_TTL,
  RequestError,
  secureResponse,
  sha256,
  validateOrigin,
  type SecureResponseOptions,
} from './security.js';

export class AuthAuthority extends DurableObject<Env> {
  private readonly queue = new SerialQueue();
  private readonly database: SqliteKV;
  private lastCleanup = 0;
  private async maintain(): Promise<void> {
    if (Date.now() - this.lastCleanup >= 60_000) {
      this.database.cleanup();
      this.lastCleanup = Date.now();
    }
    const remaining =
      this.ctx.storage.sql
        .exec<{ count: number }>(
          'SELECT (SELECT count(*) FROM oauth_kv) + (SELECT count(*) FROM oauth_consumed_refresh) + (SELECT count(*) FROM oauth_revoked_grants) AS count',
        )
        .toArray()[0]?.count ?? 0;
    if (remaining && (await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(Date.now() + 60_000);
  }
  override async alarm(): Promise<void> {
    try {
      await this.queue.run(async () => {
        this.lastCleanup = 0;
        await this.maintain();
      });
    } catch {
      throw new Error('Authority maintenance unavailable');
    }
  }
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.database = new SqliteKV(ctx.storage.sql, {
      maxTokenLifetimeSeconds: MARKER_TTL,
    });
    ctx.storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS request_limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL)',
    );
  }
  private count(key: string, maximum: number, seconds = 60): boolean {
    const now = Math.floor(Date.now() / 1000);
    this.ctx.storage.sql.exec(
      'DELETE FROM request_limits WHERE expires_at <= ?',
      now,
    );
    const row = this.ctx.storage.sql
      .exec<{ count: number }>(
        'SELECT count FROM request_limits WHERE key = ?',
        key,
      )
      .toArray()[0];
    if (row && row.count >= maximum) return false;
    this.ctx.storage.sql.exec(
      'INSERT INTO request_limits (key, count, expires_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = count + 1',
      key,
      now + seconds,
    );
    return true;
  }
  override async fetch(incoming: Request): Promise<Response> {
    try {
      return await this.queue.run(async () => {
        // The singleton authority serializes this scope; dependency diagnostics may
        // include grant IDs and exception details, so never emit their arguments.
        const warn = console.warn;
        const error = console.error;
        console.warn = () => undefined;
        console.error = () => undefined;
        try {
          await this.maintain();
          const origin = publicOrigin(this.env);
          if (!this.count('global', 1000))
            return errorResponse(429, 'rate_limited');
          validateOrigin(incoming, this.env);
          const category =
            new URL(incoming.url).pathname === '/oauth/register'
              ? 'register'
              : 'request';
          const peer = await sha256(
            JSON.stringify([
              origin,
              incoming.headers.get('CF-Connecting-IP') ?? 'anonymous',
            ]),
          );
          if (
            !this.count(
              `${category}:${peer}`,
              category === 'register' ? 10 : 120,
            ) ||
            (category === 'register' &&
              !this.count('registrations', 100, 86400))
          )
            return errorResponse(429, 'rate_limited');
          const request = await boundedRequest(incoming);
          const path = new URL(request.url).pathname;
          const requestEnv: RequestEnv = {
            ...this.env,
            storage: this.database,
            // Deliberate sole library boundary: real KV is never read for authority.
            OAUTH_KV: providerStorage(this.database) as unknown as KVNamespace,
            limitIdentity: async (identity) =>
              this.count(`identity:${await sha256(identity)}`, 120),
          };
          if (
            path === '/oauth/token' &&
            request.method === 'POST' &&
            request.headers
              .get('Content-Type')
              ?.split(';')[0]
              ?.trim()
              .toLowerCase() === 'application/x-www-form-urlencoded'
          ) {
            const parameters = new URLSearchParams(
              await request.clone().text(),
            );
            if (
              parameters.getAll('refresh_token').length === 1 &&
              parameters.get('grant_type') === 'refresh_token'
            )
              requestEnv.refreshHash = await sha256(
                parameters.get('refresh_token')!,
              );
          }
          const provider = new OAuthAuthorizationServer<RequestEnv>({
            issuer: origin,
            resources: [`${origin}/mcp`],
            authorizeEndpoint: `${origin}/authorize`,
            tokenEndpoint: `${origin}/oauth/token`,
            clientRegistrationEndpoint: `${origin}/oauth/register`,
            scopesSupported: ['devices:read', 'devices:control'],
            accessTokenTTL: ACCESS_TTL,
            refreshTokenTTL: REFRESH_TTL,
            clientRegistrationTTL: 86400,
            clientIdMetadataDocumentEnabled: false,
            // This deployment supports public clients and shared-secret client auth.
            // Disable remote assertion keys so Provider never performs unbounded JWKS egress.
            clientRegistrationCallback: ({ clientMetadata }) => {
              const method =
                clientMetadata.token_endpoint_auth_method ??
                'client_secret_basic';
              if (
                !['none', 'client_secret_basic', 'client_secret_post'].includes(
                  String(method),
                ) ||
                ['jwks', 'jwks_uri', 'software_statement'].some(
                  (key) => key in clientMetadata,
                )
              )
                return {
                  code: 'invalid_client_metadata',
                  description: 'Client authentication method is unsupported',
                };
            },
            allowPrivateUseRedirectUris: false,
            allowTokenExchangeGrant: false,
            onError: ({ status, code, headers }) => {
              const response = errorResponse(
                status,
                /^[a-z_]+$/.test(code) ? code : 'server_error',
              );
              for (const [name, value] of Object.entries(headers)) {
                if (
                  ['www-authenticate', 'retry-after', 'allow'].includes(
                    name.toLowerCase(),
                  )
                )
                  response.headers.set(name, value);
              }
              return response;
            },
            tokenExchangeCallback: async ({
              clientId,
              grantType,
              userId,
              grantId,
              props,
              env,
            }) => {
              if (
                !clientAllowed(clientId, env) ||
                !isOwner(props, env) ||
                userId !==
                  (await sha256(JSON.stringify([props.iss, props.sub])))
              ) {
                env.storage.revokeGrant(userId, grantId, MARKER_TTL);
                throw new OAuthError('invalid_grant', {
                  description: 'Authorization is no longer valid',
                });
              }
              if (grantType === GrantType.REFRESH_TOKEN) {
                if (
                  !env.refreshHash ||
                  !env.storage.consumeRefresh(env.refreshHash, MARKER_TTL, {
                    userId,
                    grantId,
                    clientId,
                  })
                ) {
                  env.storage.revokeGrant(userId, grantId, MARKER_TTL);
                  throw new OAuthError('invalid_grant', {
                    description: 'Authorization is no longer valid',
                  });
                }
              }
            },
          });
          requestEnv.OAUTH_PROVIDER = provider.getOAuthApi(requestEnv);
          const providerContext = {
            props: {},
            waitUntil: (promise: Promise<unknown>) =>
              this.ctx.waitUntil(promise),
          } as unknown as ExecutionContext;
          let response: Response;
          const securityOptions: SecureResponseOptions = {};
          if (
            path.startsWith('/mcp') ||
            path.startsWith('/.well-known/oauth-protected-resource')
          ) {
            const resourceServer = new OAuthResourceServer<RequestEnv>({
              resourceMetadata: {
                resource: `${origin}/mcp`,
                authorization_servers: [origin],
              },
              requiredScopes: ['devices:read', 'devices:control'],
              handler: createMcpHandler(),
              validateToken: (env) => (resource, token) =>
                provider.validateToken(resource, token, env),
            });
            response = await resourceServer.fetch(
              request,
              requestEnv,
              providerContext,
            );
          } else if (['/authorize', '/callback', '/health'].includes(path)) {
            response = await createBrowserApp().fetch(
              request,
              requestEnv,
              providerContext,
            );
            if (
              request.method === 'GET' &&
              path === '/authorize' &&
              response.status === 200 &&
              response.headers
                .get('Content-Type')
                ?.split(';')[0]
                ?.trim()
                .toLowerCase() === 'text/html'
            ) {
              // A no-referrer document makes a native form POST send Origin: null.
              // Keep the exact POST Origin check and permit only this consent document.
              securityOptions.referrerPolicy = 'same-origin';
            }
          } else
            response = await provider.fetch(
              request,
              requestEnv,
              providerContext,
            );
          if (
            requestEnv.refreshHash &&
            this.database.isRefreshConsumed(requestEnv.refreshHash) &&
            response.status === 400
          ) {
            const failure: unknown = await response.clone().json();
            if (
              typeof failure === 'object' &&
              failure !== null &&
              'error' in failure &&
              failure.error === 'invalid_grant'
            ) {
              const association = this.database.consumedRefreshIdentity(
                requestEnv.refreshHash,
              );
              // This lookup is by an exact opaque-token hash, never attacker-supplied IDs.
              if (association)
                this.database.revokeGrant(
                  association.userId,
                  association.grantId,
                  MARKER_TTL,
                );
            }
          }
          await this.maintain();
          return secureResponse(response, securityOptions);
        } catch (error) {
          return error instanceof RequestError
            ? errorResponse(error.status, error.code)
            : errorResponse(503, 'temporarily_unavailable');
        } finally {
          console.warn = warn;
          console.error = error;
        }
      });
    } catch {
      return errorResponse(503, 'authority_busy');
    }
  }
}
