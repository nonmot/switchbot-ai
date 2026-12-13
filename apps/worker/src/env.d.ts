export interface Env {
  OAUTH_KV: KVNamespace;
  SERVICE_STAGE: string;
}

declare global {
  namespace Cloudflare {
    interface Env {
      OAUTH_KV: KVNamespace;
      SERVICE_STAGE: string;
    }
  }
}
