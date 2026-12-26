import { z } from 'zod';
import type { Env, OwnerIdentity } from './env.js';

export const ACCESS_TTL = 300;
export const REFRESH_TTL = 2_592_000;
export const MARKER_TTL = REFRESH_TTL + 600;
export const GOOGLE_AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
export const GOOGLE_JWKS = 'https://www.googleapis.com/oauth2/v3/certs';
export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}
export function publicOrigin(env: Env): string {
  try {
    const url = new URL(env.PUBLIC_ORIGIN);
    if (
      url.protocol !== 'https:' ||
      url.origin !== env.PUBLIC_ORIGIN ||
      url.username ||
      url.password
    )
      throw new Error();
    return url.origin;
  } catch {
    throw new RequestError(503, 'configuration_error');
  }
}
export function ownerIdentity(env: Env): OwnerIdentity {
  if (
    !['https://accounts.google.com', 'accounts.google.com'].includes(
      env.OWNER_ISSUER ?? '',
    ) ||
    !env.OWNER_SUB ||
    !/^[\x21-\x7e]{1,255}$/.test(env.OWNER_SUB)
  )
    throw new RequestError(403, 'access_denied');
  return { iss: env.OWNER_ISSUER!, sub: env.OWNER_SUB };
}
export function isOwner(props: unknown, env: Env): props is OwnerIdentity {
  const parsed = z
    .object({ iss: z.string(), sub: z.string() })
    .strict()
    .safeParse(props);
  if (!parsed.success) return false;
  const owner = ownerIdentity(env);
  return parsed.data.iss === owner.iss && parsed.data.sub === owner.sub;
}
export async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}
export function randomVerifier(): string {
  return crypto.randomUUID() + crypto.randomUUID();
}
export async function pkceChallenge(verifier: string): Promise<string> {
  const bytes = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(verifier),
  );
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}
export interface SecureResponseOptions {
  referrerPolicy?: 'no-referrer' | 'same-origin';
}
export function secureResponse(
  response: Response,
  { referrerPolicy = 'no-referrer' }: SecureResponseOptions = {},
): Response {
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-store');
  headers.set('Pragma', 'no-cache');
  headers.set(
    'Content-Security-Policy',
    "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  );
  headers.set('X-Frame-Options', 'DENY');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', referrerPolicy);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
export function errorResponse(status: number, code: string): Response {
  return secureResponse(Response.json({ error: code }, { status }));
}
export function validateOrigin(request: Request, env: Env): void {
  const canonical = publicOrigin(env);
  if (new URL(request.url).origin !== canonical)
    throw new RequestError(400, 'invalid_origin');
  if (!new URL(request.url).pathname.startsWith('/mcp')) return;
  const origin = request.headers.get('Origin');
  if (origin === null) return;
  let allowed: unknown;
  try {
    allowed = JSON.parse(env.ALLOWED_ORIGINS ?? '[]');
  } catch {
    throw new RequestError(503, 'configuration_error');
  }
  if (
    !Array.isArray(allowed) ||
    !allowed.every(
      (item) =>
        typeof item === 'string' &&
        (() => {
          try {
            return (
              new URL(item).origin === item &&
              ['https:', 'http:'].includes(new URL(item).protocol)
            );
          } catch {
            return false;
          }
        })(),
    )
  )
    throw new RequestError(503, 'configuration_error');
  if (
    !allowed.includes(origin) ||
    (() => {
      try {
        return new URL(origin).origin !== origin;
      } catch {
        return true;
      }
    })()
  )
    throw new RequestError(403, 'invalid_origin');
}

/** Deadline includes stream reads; cancellation is never awaited. */
export async function readBounded(
  request: Request | Response,
  maxBytes: number,
  timeoutMs = 2_000,
): Promise<Uint8Array<ArrayBuffer>> {
  const cancel = () => {
    try {
      void request.body?.cancel().catch(() => undefined);
    } catch {
      /* reader owns cancellation below */
    }
  };
  const length = request.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes)) {
    cancel();
    throw new RequestError(413, 'request_too_large');
  }
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const operation = async () => {
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.byteLength;
      if (length > maxBytes) throw new RequestError(413, 'request_too_large');
      chunks.push(next.value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  };
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new RequestError(408, 'request_timeout')),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    void reader.cancel().catch(() => undefined);
    // Releasing while a read is outstanding rejects that read, and keeps no mutation alive.
    reader.releaseLock();
  }
}
export async function boundedRequest(request: Request): Promise<Request> {
  if (request.url.length > 8192) throw new RequestError(414, 'invalid_request');
  if (request.method === 'GET' || request.method === 'HEAD') return request;
  const bytes = await readBounded(request, 16_384);
  return new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body: bytes,
  });
}
export async function externalJson(
  url: string,
  init: RequestInit = {},
): Promise<unknown> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      abort.abort();
      reject(new RequestError(503, 'identity_unavailable'));
    }, 3_000);
  });
  try {
    return await Promise.race([
      (async () => {
        const response = await fetch(url, {
          ...init,
          redirect: 'error',
          signal: abort.signal,
        });
        if (!response.ok) {
          void response.body?.cancel().catch(() => undefined);
          throw new RequestError(403, 'access_denied');
        }
        const bytes = await readBounded(response, 131_072);
        try {
          return JSON.parse(
            new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
              bytes,
            ),
          ) as unknown;
        } catch {
          throw new RequestError(403, 'access_denied');
        }
      })(),
      deadline,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    abort.abort();
  }
}

export function clientAllowed(clientId: string, env: Env): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(env.REVOKED_CLIENT_IDS ?? '[]');
  } catch {
    throw new RequestError(503, 'configuration_error');
  }
  const list = z.array(z.string().min(1).max(512)).max(100).safeParse(parsed);
  if (!list.success) throw new RequestError(503, 'configuration_error');
  return !list.data.includes(clientId);
}
