import type { SqliteKV } from './sqlite-kv.js';
import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';

export interface Env {
  PUBLIC_ORIGIN: string;
  SERVICE_STAGE: string;
  ALLOWED_ORIGINS?: string;
  REVOKED_CLIENT_IDS?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  OWNER_ISSUER?: string;
  OWNER_SUB?: string;
  SWITCHBOT_TOKEN?: string;
  SWITCHBOT_SECRET?: string;
  DEVICE_CONFIG?: string;
  AUTHORITY: DurableObjectNamespace;
}
export interface RequestEnv extends Env {
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER?: OAuthHelpers;
  storage: SqliteKV;
  refreshHash?: string;
  limitIdentity: (identity: string) => Promise<boolean>;
}
export interface OwnerIdentity {
  iss: string;
  sub: string;
}

type WorkerBindings = Env;

declare global {
  namespace Cloudflare {
    // Cloudflare requires an open interface for generated binding augmentation.
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type
    interface Env extends WorkerBindings {}
  }
}
