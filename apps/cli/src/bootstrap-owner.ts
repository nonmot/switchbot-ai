import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, resolve } from 'node:path';
import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose';
import type { JWTVerifyGetKey } from 'jose';
import {
  startAuthorization,
  exchangeAuthorization,
} from '@modelcontextprotocol/sdk/client/auth.js';
import { boundedFetch, loopbackLogin, openBrowser } from './oauth-client.js';
import { privateDirectory, writePrivateFile } from './token-store.js';

const ISSUER = 'https://accounts.google.com';
const TOKEN = 'https://oauth2.googleapis.com/token';
const JWKS = 'https://www.googleapis.com/oauth2/v3/certs';
export interface VerifiedOwner {
  iss: string;
  sub: string;
}
export async function verifyGoogleOwner(
  idToken: string,
  options: {
    clientID: string;
    nonce: string;
    key: JWTVerifyGetKey;
  },
): Promise<VerifiedOwner> {
  const { payload } = await jwtVerify(idToken, options.key, {
    issuer: [ISSUER, 'accounts.google.com'],
    audience: options.clientID,
    algorithms: ['RS256'],
    requiredClaims: ['iss', 'sub', 'aud', 'exp', 'iat', 'nonce'],
  });
  if (
    !payload.sub ||
    payload.nonce !== options.nonce ||
    (payload.azp !== undefined && payload.azp !== options.clientID) ||
    (Array.isArray(payload.aud) &&
      payload.aud.length > 1 &&
      payload.azp !== options.clientID)
  )
    throw new Error('Google identity binding mismatch');
  return { iss: payload.iss!, sub: payload.sub };
}
/** Local trusted setup only. Never installs an owner through a public Worker login. */
export async function bootstrapOwner(options: {
  clientID: string;
  clientSecret?: string;
  outputFile?: string;
  loopbackPort: number;
  fetch?: typeof fetch;
  browser?: (url: URL) => Promise<void>;
  print?: (text: string) => void;
}): Promise<VerifiedOwner> {
  const network = options.fetch ?? fetch;
  const googleFetch: typeof fetch = async (input, init) => {
    const value = input instanceof Request ? input.url : String(input);
    if (value !== TOKEN && value !== JWKS)
      throw new Error('Unexpected Google endpoint');
    const response = await boundedFetch(input, init, network, 15_000, 262_144);
    if (
      response.redirected ||
      (response.status >= 300 && response.status < 400) ||
      (response.url && response.url !== value)
    )
      throw new Error('Google redirect refused');
    return response;
  };
  if (
    !Number.isInteger(options.loopbackPort) ||
    options.loopbackPort < 1 ||
    options.loopbackPort > 65535
  )
    throw new Error('Bootstrap requires a fixed registered loopback port');
  const callback = await loopbackLogin(120_000, options.loopbackPort);
  const nonce = randomBytes(32).toString('base64url');
  try {
    const metadata = {
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/o/oauth2/v2/auth`,
      token_endpoint: TOKEN,
      response_types_supported: ['code'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
    };
    const client = {
      client_id: options.clientID,
      ...(options.clientSecret ? { client_secret: options.clientSecret } : {}),
    };
    const { authorizationUrl, codeVerifier } = await startAuthorization(
      ISSUER,
      {
        metadata,
        clientInformation: client,
        redirectUrl: callback.redirectUrl,
        scope: 'openid email',
        state: callback.state,
      },
    );
    authorizationUrl.searchParams.set('nonce', nonce);
    authorizationUrl.searchParams.set('access_type', 'online');
    await (options.browser ?? openBrowser)(authorizationUrl);
    const tokens = await exchangeAuthorization(ISSUER, {
      metadata,
      clientInformation: client,
      authorizationCode: await callback.code,
      codeVerifier,
      redirectUri: callback.redirectUrl,
      fetchFn: googleFetch,
    });
    if (typeof tokens.id_token !== 'string')
      throw new Error('Google ID token missing');
    const key = createRemoteJWKSet(new URL(JWKS), {
      [customFetch]: googleFetch,
    });
    const owner = await verifyGoogleOwner(tokens.id_token, {
      clientID: options.clientID,
      nonce,
      key,
    });
    if (options.outputFile) {
      const file = resolve(options.outputFile);
      await privateDirectory(dirname(file));
      // Do not create a personal identity file unless Git already excludes that exact path.
      await promisify(execFile)(
        'git',
        ['check-ignore', '--quiet', '--', file],
        { cwd: dirname(file) },
      );
      await writePrivateFile(file, owner);
    }
    (options.print ?? console.log)(JSON.stringify(owner));
    return owner;
  } finally {
    await callback.close();
  }
}
