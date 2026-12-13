import { Hono } from 'hono';
import { AuthorizationError } from '@cloudflare/workers-oauth-provider';
import { z } from 'zod';
import type { RequestEnv } from './env.js';
import { googleIdentity } from './google.js';
import {
  clientAllowed,
  errorResponse,
  GOOGLE_AUTHORIZE,
  ownerIdentity,
  pkceChallenge,
  publicOrigin,
  randomVerifier,
  RequestError,
  sha256,
} from './security.js';

const escape = (value: string) =>
  value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const scopes = new Set(['devices:read', 'devices:control']);
function validateAuth(
  request: {
    clientId: string;
    scope: string[];
    codeChallenge?: string;
    codeChallengeMethod?: string;
    resource?: string;
  },
  env: RequestEnv,
) {
  if (!clientAllowed(request.clientId, env))
    throw new RequestError(403, 'access_denied');
  if (
    !request.scope.length ||
    !request.scope.every((scope) => scopes.has(scope)) ||
    new Set(request.scope).size !== request.scope.length
  )
    throw new RequestError(400, 'invalid_scope');
  if (
    request.codeChallengeMethod !== 'S256' ||
    !request.codeChallenge ||
    !/^[A-Za-z0-9_-]{43}$/.test(request.codeChallenge)
  )
    throw new RequestError(400, 'invalid_request');
  if (request.resource !== `${publicOrigin(env)}/mcp`)
    throw new RequestError(400, 'invalid_target');
}
export function createBrowserApp() {
  const app = new Hono<{ Bindings: RequestEnv }>();
  app.onError((error) =>
    error instanceof RequestError
      ? errorResponse(error.status, error.code)
      : error instanceof AuthorizationError
        ? errorResponse(400, 'invalid_request')
        : errorResponse(503, 'temporarily_unavailable'),
  );
  app.get('/health', (c) =>
    c.json({ service: 'switchbot-ai', stage: c.env.SERVICE_STAGE }),
  );
  app.get('/authorize', async (c) => {
    ownerIdentity(c.env);
    if (!c.env.GOOGLE_CLIENT_ID || !c.env.GOOGLE_CLIENT_SECRET)
      throw new RequestError(503, 'configuration_error');
    const parameters = new URL(c.req.url).searchParams;
    if (
      [...parameters.keys()].some((key) => parameters.getAll(key).length !== 1)
    )
      throw new RequestError(400, 'invalid_request');
    const oauth = c.env.OAUTH_PROVIDER!;
    const request = await oauth.parseAuthRequest(c.req.raw);
    validateAuth(request, c.env);
    const details = await oauth.describeConsent(request);
    const consent = await oauth.beginConsent(request);
    const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Authorize client</title><h1>Allow ${escape(details.clientName)}?</h1><p>This client registered its own name. Access returns to ${escape(details.redirectHost)}.</p>${details.redirectIsLoopback ? '<p>Continue only if you just started signing in from an app on this computer.</p>' : ''}<p>Client ID: ${escape(request.clientId)}</p><p>Requested access: ${details.scope.map(escape).join(', ')}</p><form method="post" action="/authorize"><input type="hidden" name="handle" value="${escape(consent.handle)}"><button name="decision" value="approve">Allow</button><button name="decision" value="deny">Deny</button></form></html>`;
    consent.headers.set('Content-Type', 'text/html; charset=utf-8');
    return new Response(html, { headers: consent.headers });
  });
  app.post('/authorize', async (c) => {
    if (c.req.header('Origin') !== publicOrigin(c.env))
      throw new RequestError(403, 'invalid_origin');
    const contentType = c.req
      .header('Content-Type')
      ?.split(';')[0]
      ?.trim()
      .toLowerCase();
    if (contentType !== 'application/x-www-form-urlencoded')
      throw new RequestError(400, 'invalid_request');
    const form = new URLSearchParams(await c.req.text());
    if (
      [...form.keys()].some(
        (key) =>
          !['handle', 'decision'].includes(key) ||
          form.getAll(key).length !== 1,
      ) ||
      !form.get('handle') ||
      !['approve', 'deny'].includes(form.get('decision') ?? '')
    )
      throw new RequestError(400, 'invalid_request');
    const oauth = c.env.OAUTH_PROVIDER!;
    if (form.get('decision') === 'deny') {
      const denied = await oauth.denyConsent(c.req.raw, form.get('handle')!);
      return new Response(null, { status: 302, headers: denied.headers });
    }
    const approved = await oauth.approveConsent(c.req.raw, form.get('handle')!);
    validateAuth(approved.request, c.env);
    const verifier = randomVerifier();
    const nonce = randomVerifier();
    const upstream = await oauth.beginUpstream(approved.request, {
      data: { verifier, nonce },
      headers: approved.headers,
    });
    const google = new URL(GOOGLE_AUTHORIZE);
    google.search = new URLSearchParams({
      client_id: c.env.GOOGLE_CLIENT_ID!,
      redirect_uri: `${publicOrigin(c.env)}/callback`,
      response_type: 'code',
      scope: 'openid email',
      state: upstream.state,
      nonce,
      code_challenge: await pkceChallenge(verifier),
      code_challenge_method: 'S256',
    }).toString();
    upstream.headers.set('Location', google.href);
    return new Response(null, { status: 302, headers: upstream.headers });
  });
  app.get('/callback', async (c) => {
    const query = new URL(c.req.url).searchParams;
    if (
      query.getAll('state').length !== 1 ||
      query.getAll('code').length > 1 ||
      query.getAll('error').length > 1
    )
      throw new RequestError(400, 'invalid_request');
    const oauth = c.env.OAUTH_PROVIDER!;
    const resumed = await oauth.finishUpstream(c.req.raw);
    const transaction = z
      .object({
        verifier: z.string().min(43).max(128),
        nonce: z.string().min(43).max(128),
      })
      .strict()
      .safeParse(resumed.data);
    if (!transaction.success || !query.get('code') || query.has('error'))
      throw new RequestError(403, 'access_denied');
    validateAuth(resumed.request, c.env);
    const identity = await googleIdentity(
      query.get('code')!,
      transaction.data,
      c.env,
    );
    const userId = await sha256(JSON.stringify([identity.iss, identity.sub]));
    const { redirectTo } = await oauth.completeAuthorization({
      request: resumed.request,
      userId,
      metadata: {},
      scope: resumed.request.scope,
      props: identity,
      revokeExistingGrants: false,
    });
    resumed.headers.set('Location', redirectTo);
    return new Response(null, { status: 302, headers: resumed.headers });
  });
  return app;
}
