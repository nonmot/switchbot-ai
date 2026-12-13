import type { ProviderKV } from './sqlite-kv.js';
import { SqliteKV } from './sqlite-kv.js';
import { MARKER_TTL } from './security.js';

/** Pinned Provider1.4.2 only lists a family token prefix inside revokeGrant,
 * after refresh hash and client ownership validation. Snapshot first; persist a
 * tombstone before returning keys for deletion. Access-only revoke never lists. */
export function providerStorage(database: SqliteKV): ProviderKV {
  return {
    get: database.get.bind(database),
    put: database.put.bind(database),
    delete: database.delete.bind(database),
    async list(options) {
      const page = await database.list(options);
      if (
        !options?.prefix ||
        options.prefix === 'token:' ||
        !options.prefix.startsWith('token:') ||
        !page.keys.length
      )
        return page;
      let sawStoredIdentity = false;
      for (const key of page.keys) {
        const record = await database.get<Record<string, unknown>>(
          key.name,
          'json',
        );
        if (
          !record ||
          typeof record.userId !== 'string' ||
          typeof record.grantId !== 'string'
        )
          continue;
        sawStoredIdentity = true;
        if (options.prefix === `token:${record.userId}:${record.grantId}:`) {
          database.revokeGrant(record.userId, record.grantId, MARKER_TTL);
          return page;
        }
      }
      if (!sawStoredIdentity)
        throw new Error('Revocation identity unavailable');
      return page;
    },
  };
}
