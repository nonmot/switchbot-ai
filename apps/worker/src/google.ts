import { createLocalJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';
import type { Env, OwnerIdentity } from './env.js';
import {
  externalJson,
  GOOGLE_JWKS,
  GOOGLE_TOKEN,
  isOwner,
  publicOrigin,
  RequestError,
} from './security.js';

export interface GoogleTransaction {
  verifier: string;
  nonce: string;
}
export async function googleIdentity(
  code: string,
  transaction: GoogleTransaction,
  env: Env,
): Promise<OwnerIdentity> {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET)
    throw new RequestError(503, 'configuration_error');
  const tokens = z
    .object({ id_token: z.string().min(1).max(20_000) })
    .safeParse(
      await externalJson(GOOGLE_TOKEN, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: env.GOOGLE_CLIENT_ID,
          client_secret: env.GOOGLE_CLIENT_SECRET,
          redirect_uri: `${publicOrigin(env)}/callback`,
          grant_type: 'authorization_code',
          code_verifier: transaction.verifier,
        }).toString(),
      }),
    );
  if (!tokens.success) throw new RequestError(403, 'access_denied');
  const jwks = z
    .object({ keys: z.array(z.record(z.string(), z.unknown())).min(1).max(10) })
    .parse(await externalJson(GOOGLE_JWKS));
  try {
    const { payload } = await jwtVerify(
      tokens.data.id_token,
      createLocalJWKSet(jwks),
      {
        algorithms: ['RS256'],
        issuer: ['https://accounts.google.com', 'accounts.google.com'],
        audience: env.GOOGLE_CLIENT_ID,
        requiredClaims: ['iss', 'sub', 'aud', 'exp', 'iat', 'nonce'],
        maxTokenAge: '10m',
        clockTolerance: 0,
      },
    );
    if (
      payload.nonce !== transaction.nonce ||
      (Array.isArray(payload.aud) &&
        payload.aud.length > 1 &&
        payload.azp !== env.GOOGLE_CLIENT_ID) ||
      (payload.azp !== undefined && payload.azp !== env.GOOGLE_CLIENT_ID)
    )
      throw new Error();
    const identity = { iss: payload.iss, sub: payload.sub };
    if (!isOwner(identity, env)) throw new Error();
    return identity;
  } catch {
    throw new RequestError(403, 'access_denied');
  }
}
