import type { Env } from './env.js';
import { errorResponse } from './security.js';
export { AuthAuthority } from './authority.js';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      // One named authority per deployment; staging/production use separate namespaces.
      return await env.AUTHORITY.get(
        env.AUTHORITY.idFromName('authority-v1'),
      ).fetch(request);
    } catch {
      return errorResponse(503, 'temporarily_unavailable');
    }
  },
} satisfies ExportedHandler<Env>;
