import { afterEach, beforeEach, vi } from 'vitest';

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('Unmocked external fetch is forbidden in unit tests');
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());
